import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { AgyCli } from '../cli.mjs';
import { Store } from '../store.mjs';
import { TaskService } from '../service.mjs';
import { registerRoutes } from '../index.mjs';
import { validateTask, safeError, normalizeUsage } from '../task.mjs';

const fixture = fileURLToPath(new URL('./fake-cli.mjs', import.meta.url));
const task = request => validateTask({ kind: 'reply', request, context: { messages: [{ role: 'user', content: 'hello' }] }, defaultModel: 'gemini-test-high' });
function fakeCli() {
    const cli = new AgyCli({ env: { ...process.env, AG_REFRESH_TOKEN: 'old-token', GEMINI_API_KEY: 'do-not-use', GOOGLE_API_KEY: 'do-not-use' }, commandFactory: args => ({ command: process.execPath, args: [fixture, ...args] }) });
    cli.binary = process.execPath; cli.info = { available: true, cliVersion: 'test' }; cli.subscriptionMode = async () => {};
    return cli;
}
async function temporary() { return fs.mkdtemp(path.join(os.tmpdir(), 'ag-tests-')); }
async function cleanup(directory) {
    if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('ag-tests-')) throw new Error('Unexpected test cleanup path');
    await fs.rm(directory, { recursive: true, force: true });
}
test('validates requests and rejects model flag injection and non-text messages', () => {
    assert.throws(() => validateTask({ ...task('safe'), defaultModel: '--remote-agent' }), /모델/);
    assert.throws(() => validateTask({ ...task('safe'), context: { messages: [{ role: 'user', content: [{ type: 'image_url' }] }] } }), /텍스트/);
    assert.throws(() => validateTask({ ...task('safe'), kind: 'automatic-loop' }), /작업/);
});
test('maps exact usage without inventing token counts and redacts account verification links', () => {
    assert.equal(normalizeUsage({ input_tokens: 10 }), null);
    assert.equal(normalizeUsage({ input_tokens: 10, output_tokens: 5, total_tokens: 17 }).totalTokens, 17);
    assert.match(safeError('Eligibility check failed https://accounts.google.com/?plt=private'), /계정 확인/);
    assert.match(safeError('HTTP 503: No capacity available for model gemini-test'), /HTTP 503/);
    assert.doesNotMatch(safeError('Bearer token ya29.secret ?code=private'), /secret|private|Bearer token/);
});
test('official print execution handles split UTF-8 and only exposes response deltas', async () => {
    const cli = fakeCli(), events = [];
    const result = await cli.generate(task('normal'), { onEvent: event => events.push(event) });
    assert.equal(result.response, '한글 완성 답변'); assert.equal(result.conversationId, 'fixture-conversation');
    assert.equal(result.usage.totalTokens, 41);
    assert.equal(events.filter(event => event.type === 'delta').map(event => event.text).join(''), result.response);
    assert.doesNotMatch(JSON.stringify(events), /must not be displayed/);
});
test('legacy token and API keys are not inherited by the subprocess', async () => { await fakeCli().generate(task('environment')); });
test('failed terminal states, nonzero exits and missing completion never become successful replies', async () => {
    for (const request of ['failed', 'exit-failure', 'no-result']) await assert.rejects(fakeCli().generate(task(request)));
});
test('long user data is carried in a task file, never in CLI arguments', async () => {
    const cli = fakeCli(); const original = cli.commandFactory;
    cli.commandFactory = args => {
        assert.ok(args.includes('-p')); assert.ok(args.includes('--settings')); assert.ok(args.includes('--add-dir')); assert.ok(args.includes('--disable-slash-commands'));
        assert.ok(!args.join(' ').includes('unique-material'));
        return original(args);
    };
    await cli.generate(task('unique-material ' + '가'.repeat(9000)));
});
test('canceling an actual subprocess terminates it and discards its partial answer', async () => {
    const controller = new AbortController(); let partial = false;
    await assert.rejects(fakeCli().generate(task('hang'), { signal: controller.signal, onEvent: event => {
        if (event.type === 'delta') { partial = true; controller.abort(); }
    } }), error => error.canceled === true);
    assert.equal(partial, true);
});
test('models parser uses CLI rows, not a fabricated model catalog', async () => {
    assert.deepEqual(await fakeCli().models(), [{ id: 'gemini-test-high', name: 'Test model (High)' }]);
});
test('upstream 503 stops the owned CLI instead of waiting for its internal retries', async () => {
    await assert.rejects(fakeCli().generate(task('capacity')), /HTTP 503/);
});
test('store serializes updates, retains settings on reset and survives restart', async () => {
    const directory = await temporary();
    try {
        const store = await new Store(directory).init();
        await Promise.all([store.saveSettings({ defaultModel: 'gemini-test-high' }), store.record({ id: '1' }), store.record({ id: '2' })]);
        assert.equal(store.usage().history.length, 2);
        await store.reset(); const restarted = await new Store(directory).init();
        assert.equal(restarted.settings.defaultModel, 'gemini-test-high'); assert.equal(restarted.usage().history.length, 0);
    } finally { await cleanup(directory); }
});

async function serverFixture() {
    const directory = await temporary(), service = new TaskService(directory, { cli: fakeCli() });
    await service.store.init();
    const routes = new Map();
    registerRoutes({ get: (name, handler) => routes.set('GET ' + name, handler), post: (name, handler) => routes.set('POST ' + name, handler) }, service);
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://localhost'); req.query = Object.fromEntries(url.searchParams);
        req.user = { profile: { admin: req.headers['x-test-admin'] === '1', handle: req.headers['x-test-owner'] || 'a' } };
        res.status = code => { res.statusCode = code; return res; };
        res.json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
        const handler = routes.get(req.method + ' ' + url.pathname);
        if (!handler) { res.statusCode = 404; return res.end(); }
        let raw = ''; for await (const chunk of req) raw += chunk;
        req.body = raw ? JSON.parse(raw) : {}; await handler(req, res);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return { service, url: `http://127.0.0.1:${server.address().port}`, close: async () => { await service.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await cleanup(directory); } };
}
test('real HTTP task route streams one terminal result and writes only metadata to history', async () => {
    const fixture = await serverFixture();
    try {
        const res = await fetch(fixture.url + '/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(task('normal')) });
        const events = (await res.text()).trim().split('\n').map(JSON.parse);
        assert.equal(events.filter(event => event.type === 'result').length, 1);
        assert.equal(events.at(-1).response, '한글 완성 답변');
        const history = fixture.service.store.usage().history;
        assert.equal(history[0].success, true); assert.equal(history[0].totalTokens, 41);
        assert.doesNotMatch(JSON.stringify(history), /hello|한글 완성 답변/);
    } finally { await fixture.close(); }
});
test('non-admin cannot change shared settings or reset usage; legacy auth and generic proxy paths are absent', async () => {
    const fixture = await serverFixture();
    try {
        for (const route of ['/settings', '/usage/reset']) assert.equal((await fetch(fixture.url + route, { method: 'POST', body: '{}' })).status, 403);
        for (const route of ['/auth/start', '/auth/finish', '/v1/chat/completions', '/sdapi/v1/txt2img']) assert.equal((await fetch(fixture.url + route, { method: 'POST', body: '{}' })).status, 404);
    } finally { await fixture.close(); }
});
test('saving model settings retains the profile endpoint in the UI status response', async () => {
    const fixture = await serverFixture(); fixture.service.apiUrl = 'http://127.0.0.1:7860/v1';
    try {
        const response = await fetch(fixture.url + '/settings', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-admin': '1' }, body: JSON.stringify({ defaultModel: 'gemini-test-high', thinkingLevel: 'auto' }) });
        const status = await response.json(); assert.equal(status.apiUrl, fixture.service.apiUrl); assert.equal(status.defaultModel, 'gemini-test-high');
    } finally { await fixture.close(); }
});
