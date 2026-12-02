import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { AgyCli } from '../cli.mjs';
import { TaskService } from '../service.mjs';
import { ProfileAdapter } from '../profile.mjs';
import { IMAGE_MODEL, validateImageTask, collectGeneratedImage, imageInfo, pngBase64 } from '../images.mjs';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=';
const body = { prompt: 'one red circle', width: 1024, height: 1024 };
const settings = { defaultModel: 'gemini-test-high', thinkingLevel: 'auto' };
const fake = () => {
    const cli = new AgyCli({ commandFactory: args => ({ command: process.execPath, args: [fileURLToPath(new URL('./fake-cli.mjs', import.meta.url)), ...args] }) });
    cli.binary = process.execPath; cli.info = { available: true, cliVersion: 'test' }; cli.subscriptionMode = async () => {}; return cli;
};
async function temp() { return fs.mkdtemp(path.join(os.tmpdir(), 'st-image-tests-')); }
async function cleanup(root) { assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); assert.match(path.basename(root), /^st-image-tests-/); await fs.rm(root, { recursive: true, force: true }); }

test('image task validates batch count, model and untrusted reference data', async () => {
    for (const invalid of [{ prompt: '' }, { ...body, batch_size: 2 }, { ...body, width: 40000 }, { ...body, init_images: ['file:///secret'] }, { ...body, init_images: [Buffer.from('<svg/>').toString('base64')] }, { ...body, imageModel: 'fake-engine' }]) await assert.rejects(validateImageTask(invalid, settings));
    const task = await validateImageTask({ ...body, init_images: ['data:image/png;base64,' + png] }, settings);
    assert.equal(task.kind, 'image'); assert.equal(task.references[0].format, 'png'); assert.deepEqual(task.context.image_task.references, ['reference-1.png']);
    assert.doesNotMatch(JSON.stringify(task.context), /iVBOR/);
});
test('official CLI execution returns actual image bytes and never a text-only completion', async () => {
    const events = [], task = await validateImageTask({ ...body, init_images: [png] }, settings);
    const result = await fake().generate(task, { onEvent: event => events.push(event) });
    assert.equal(result.images[0].data, png); assert.equal(result.images[0].width, 1); assert.equal(result.images[0].mime, 'image/png');
    assert.equal(events.some(event => event.type === 'delta'), false);
    await assert.rejects(fake().generate(await validateImageTask({ prompt: 'no-image' }, settings)), /이미지 파일/);
});
test('artifact collection excludes old files, reference inputs and unrelated conversation directories', async () => {
    const root = await temp();
    try {
        const allowed = '00000000-0000-4000-8000-000000000002', other = '00000000-0000-4000-8000-000000000003';
        for (const id of [allowed, other]) await fs.mkdir(path.join(root, id));
        await fs.writeFile(path.join(root, other, 'secret.png'), Buffer.from(png, 'base64'));
        await fs.writeFile(path.join(root, allowed, 'reference-1.png'), Buffer.from(png, 'base64'));
        await assert.rejects(collectGeneratedImage({ artifactRoot: root, conversationIds: new Set(['../' + other, allowed]), startedAt: Date.now() }), /이미지 파일/);
        const file = path.join(root, allowed, 'finished.png'); await fs.writeFile(file, Buffer.from(png, 'base64'));
        const image = await collectGeneratedImage({ artifactRoot: root, conversationIds: new Set([allowed]), startedAt: Date.now() }); assert.equal(image.data, png);
        await fs.utimes(file, new Date(0), new Date(0));
        await assert.rejects(collectGeneratedImage({ artifactRoot: root, conversationIds: new Set([allowed]), startedAt: Date.now() }), /이미지 파일/);
    } finally { await cleanup(root); }
});
async function fixture() {
    const root = await temp(), service = new TaskService(root, { cli: fake() }); await service.store.init(); await service.store.saveSettings(settings);
    const adapter = await new ProfileAdapter(service, 0).start();
    return { root, service, adapter, url: `http://127.0.0.1:${adapter.port}/sdapi/v1`, close: async () => { await service.close(); await adapter.close(); await cleanup(root); } };
}
test('native ST image extension gets an SD-compatible model list, PNG response and usage metadata', async () => {
    const f = await fixture();
    try {
        assert.equal((await (await fetch(f.url + '/options')).json()).sd_model_checkpoint, IMAGE_MODEL);
        assert.equal((await (await fetch(f.url + '/sd-models')).json())[0].model_name, IMAGE_MODEL);
        const response = await fetch(f.url + '/txt2img', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        assert.equal(response.status, 200); const image = await response.json(); assert.equal(image.images[0], png); assert.equal(JSON.parse(image.info).width, 1);
        const records = f.service.store.usage().history; assert.equal(records[0].kind, 'image'); assert.equal(records[0].success, true); assert.doesNotMatch(JSON.stringify(records), /iVBOR|one red/);
        assert.equal((await fetch(f.url + '/img2img', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, init_images: [png] }) })).status, 200);
    } finally { await f.close(); }
});
test('image interruption aborts image work and does not abort an unrelated text controller', async () => {
    const f = await fixture(); const unrelated = new AbortController(); f.adapter.controllers.add(unrelated); let ready;
    const started = new Promise(resolve => { ready = resolve; });
    f.service.cli.generate = async (_task, { signal }) => { ready(); await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('canceled'), { canceled: true })), { once: true })); };
    try {
        const pending = fetch(f.url + '/txt2img', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        await started; await fetch(f.url + '/interrupt', { method: 'POST' }); assert.equal((await pending).status, 503); assert.equal(unrelated.signal.aborted, false);
        assert.equal(f.service.status().active, 0);
    } finally { f.adapter.controllers.delete(unrelated); await f.close(); }
});
test('PNG output is kept without lossy re-encoding', async () => { const info = await imageInfo(Buffer.from(png, 'base64')); assert.equal(await pngBase64({ ...info, data: png }), png); });
test('artifact parent path aliases work without allowing redirected conversation folders', async t => {
    const root = await temp();
    try {
        const actual = path.join(root, 'actual'), alias = path.join(root, 'alias'), cid = '00000000-0000-4000-8000-000000000004';
        await fs.mkdir(path.join(actual, cid), { recursive: true });
        await fs.writeFile(path.join(actual, cid, 'image.png'), Buffer.from(png, 'base64'));
        try { await fs.symlink(actual, alias, process.platform === 'win32' ? 'junction' : 'dir'); }
        catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip('filesystem disallows test aliases'); return; } throw error; }
        assert.equal((await collectGeneratedImage({ artifactRoot: alias, conversationIds: new Set([cid]), startedAt: Date.now() })).data, png);
        const other = '00000000-0000-4000-8000-000000000005';
        await fs.symlink(path.join(actual, cid), path.join(actual, other), process.platform === 'win32' ? 'junction' : 'dir');
        await assert.rejects(collectGeneratedImage({ artifactRoot: alias, conversationIds: new Set([other]), startedAt: Date.now() }), /이미지 파일/);
    } finally { await cleanup(root); }
});
test('actual JPEG output converts to PNG on Node without a file URL fetch', async () => {
    const bytes = await fs.readFile(new URL('./fixture.jpg', import.meta.url)); const source = await imageInfo(bytes);
    const result = Buffer.from(await pngBase64({ ...source, data: bytes.toString('base64') }), 'base64');
    const info = await imageInfo(result); assert.equal(info.format, 'png'); assert.equal(info.width, source.width); assert.equal(info.height, source.height);
});
