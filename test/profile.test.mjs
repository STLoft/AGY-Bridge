import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgyCli } from '../cli.mjs';
import { TaskService } from '../service.mjs';
import { ProfileAdapter, profileTask, StopFilter } from '../profile.mjs';
import { fileURLToPath } from 'node:url';
const baseBody = { model: 'agy-default', messages: [{ role: 'system', content: 'Translate only.' }, { role: 'user', content: 'hello' }] };
async function fixture() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-profile-test-'));
    const cli = new AgyCli({ commandFactory: args => ({ command: process.execPath, args: [fileURLToPath(new URL('./fake-cli.mjs', import.meta.url)), ...args] }) });
    cli.binary = process.execPath; cli.info = { available: true, cliVersion: 'test' }; cli.subscriptionMode = async () => {};
    const service = new TaskService(root, { cli }); await service.store.init();
    const adapter = await new ProfileAdapter(service, 0).start();
    return { service, adapter, url: `http://127.0.0.1:${adapter.port}`, close: async () => {
        await service.close(); await adapter.close();
        if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('ag-profile-test-')) throw new Error('Unsafe cleanup path');
        await fs.rm(root, { recursive: true, force: true });
    } };
}
const post = (fixture, body, headers = {}) => fetch(fixture.url + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
test('translation and memory extraction stay general tasks, preserve instructions and requested JSON schema', () => {
    const value = profileTask({ ...baseBody, response_format: { type: 'json_schema', json_schema: { schema: { type: 'object', properties: { memory: { type: 'string' } } } } } }, { defaultModel: 'agy-default', thinkingLevel: 'auto' });
    assert.equal(value.task.kind, 'draft'); assert.deepEqual(value.task.context.notes, ['Translate only.']);
    assert.equal(value.task.context.messages[0].content, 'hello'); assert.equal(value.task.schema.type, 'object');
    assert.match(value.task.request, /번역.*기억 추출/);
});
test('assistant prefill means continuation and non-text inputs fail before CLI execution', () => {
    assert.equal(profileTask({ ...baseBody, messages: [{ role: 'assistant', content: '앞부분' }] }, { thinkingLevel: 'auto' }).task.kind, 'continue');
    assert.throws(() => profileTask({ ...baseBody, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }] }] }, {}), /텍스트/);
});
test('stop strings split between streaming chunks cannot leak suffix text', () => {
    const filter = new StopFilter(['\nUser:']);
    assert.equal(filter.push('hello\nUs') + filter.push('er: secret') + filter.end(), 'hello');
});
test('profile catalog and nonstream result match standard connection-manager response shapes', async () => {
    const f = await fixture();
    try {
        const catalog = await (await fetch(f.url + '/v1/models')).json(); assert.equal(catalog.data[0].id, 'agy-default');
        const response = await post(f, baseBody); assert.equal(response.status, 200);
        const data = await response.json(); assert.equal(data.choices[0].message.content, '한글 완성 답변'); assert.equal(data.usage.total_tokens, 41);
    } finally { await f.close(); }
});
test('SSE result, token accounting and end marker are compatible with native ST generation', async () => {
    const f = await fixture();
    try {
        const response = await post(f, { ...baseBody, stream: true });
        const values = (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6));
        assert.equal(values.at(-1), '[DONE]');
        const events = values.slice(0, -1).map(JSON.parse);
        assert.equal(events.flatMap(event => event.choices || []).map(choice => choice.delta?.content || '').join(''), '한글 완성 답변');
        assert.equal(events.at(-1).choices[0].finish_reason, 'stop'); assert.equal(events.at(-1).usage.total_tokens, 41);
    } finally { await f.close(); }
});
test('upstream capacity failures are errors, never successful empty answers or model fallbacks', async () => {
    const f = await fixture(); f.service.cli.generate = async () => { throw new Error('No capacity available for model gemini-test'); };
    try {
        const response = await post(f, baseBody); assert.equal(response.status, 503); assert.match((await response.json()).error.message, /HTTP 503/);
        const streamed = await (await post(f, { ...baseBody, stream: true })).text(); assert.match(streamed, /agy_task_error/); assert.doesNotMatch(streamed, /"finish_reason":"stop"/);
    } finally { await f.close(); }
});
test('browser-origin calls are blocked; local CLI profiles may leave the API key empty', async () => {
    const f = await fixture();
    try { assert.equal((await post(f, baseBody, { Origin: 'https://evil.example' })).status, 403); assert.equal((await post(f, baseBody)).status, 200); }
    finally { await f.close(); }
});
test('agent progress commentary never contaminates the final profile answer or JSON', async () => {
    const f = await fixture();
    f.service.cli.generate = async (_task, options) => {
        options.onEvent?.({ type: 'delta', text: 'I will read the task file first.' });
        return { response: '["번역 결과"]', usage: null };
    };
    try {
        const streamed = await (await post(f, { ...baseBody, stream: true })).text();
        assert.doesNotMatch(streamed, /read the task file/); assert.match(streamed, /번역 결과/);
    } finally { await f.close(); }
});
test('multiple extension requests are serialized instead of spawning concurrent AGY workers', async () => {
    const f = await fixture(); let active = 0, maximum = 0;
    f.service.cli.generate = async () => { active++; maximum = Math.max(maximum, active); await new Promise(resolve => setTimeout(resolve, 25)); active--; return { response: 'ok', usage: null }; };
    try { const replies = await Promise.all([post(f, baseBody), post(f, baseBody), post(f, baseBody)]); assert.deepEqual(replies.map(response => response.status), [200, 200, 200]); assert.equal(maximum, 1); }
    finally { await f.close(); }
});

test('profile progress can be monitored without exposing prompt or response contents', async () => {
    const f = await fixture(); let release, ready;
    const started = new Promise(resolve => { ready = resolve; });
    f.service.cli.generate = async (_task, { onEvent }) => {
        onEvent({ type: 'delta', text: 'private unfinished writing' }); ready();
        await new Promise(resolve => { release = resolve; });
        return { response: 'finished answer', usage: null };
    };
    const response = post(f, baseBody);
    try {
        await started;
        const status = f.service.status();
        assert.equal(status.active, 1); assert.equal(status.activeTasks[0].source, 'profile');
        assert.equal(status.activeTasks[0].phase, 'writing');
        assert.doesNotMatch(JSON.stringify(status), /private unfinished|Translate only|hello/);
        release(); assert.equal((await response).status, 200);
        assert.equal(f.service.store.usage().history[0].source, 'profile');
        assert.equal(f.service.status().activeTasks.length, 0);
    } finally { release?.(); await f.close(); }
});
