import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TaskService, VERSION } from './service.mjs';
import { safeError, fail } from './task.mjs';
import { ProfileAdapter } from './profile.mjs';
import { IMAGE_MODEL, validateImageTask } from './images.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
let service, adapter;
export const info = { id: 'ag-bridge', name: 'AGY Usage', description: '공식 AGY CLI 연결·잔량·텍스트·이미지 작업' };
const canManage = req => !req.user || req.user.profile?.admin === true;
const ownerOf = req => String(req.user?.profile?.handle || 'default');

export function registerRoutes(router, tasks) {
    const route = (method, name, handler, admin = false) => router[method](name, async (req, res) => {
        try {
            if (admin && !canManage(req)) fail('관리자만 설정과 기록을 변경할 수 있습니다.', 403);
            await handler(req, res);
        } catch (error) {
            if (res.headersSent) { if (!res.writableEnded && !res.destroyed) res.end(JSON.stringify({ type: 'error', error: safeError(error) }) + '\n'); }
            else res.status(error.status || 503).json({ ok: false, error: safeError(error) });
        }
    });
    route('get', '/status', async (req, res) => {
        if (req.query.refresh === '1') await tasks.cli.init();
        res.json({ ...tasks.status(canManage(req)), apiUrl: tasks.apiUrl || '', profileError: tasks.profileError || '' });
    });
    route('get', '/models', async (req, res) => res.json(await tasks.models(req.query.refresh === '1')));
    route('get', '/quota', async (req, res) => res.json(await tasks.quota(req.query.refresh === '1')));
    route('get', '/usage', async (_req, res) => res.json(tasks.store.usage()));
    route('get', '/logs', async (_req, res) => res.json({ ok: true, lines: tasks.logs }), true);
    route('post', '/settings', async (req, res) => { await tasks.store.saveSettings(req.body); res.json(tasks.status(canManage(req))); }, true);
    route('post', '/usage/reset', async (_req, res) => { await tasks.store.reset(); res.json(tasks.store.usage()); }, true);
    route('post', '/tasks', async (req, res) => tasks.task(req, res, ownerOf(req)));
    route('get', '/images/models', async (_req, res) => res.json({ ok: true, models: [{ id: IMAGE_MODEL, name: '공식 AGY 이미지 생성' }] }));
    route('post', '/images/generate', async (req, res) => tasks.task(req, res, ownerOf(req), body => validateImageTask(body, tasks.store.settings)));
    route('post', '/tasks/cancel', async (req, res) => res.json({ ok: true, canceled: tasks.cancel(String(req.body?.id || ''), ownerOf(req)) }));
    // Legacy OAuth endpoints are never registered on the ST router.
}

export async function init(router) {
    service = await new TaskService(root).init();
    try { adapter = await new ProfileAdapter(service).start(); service.apiUrl = `http://127.0.0.1:${adapter.port}/v1`; }
    catch (error) { service.profileError = safeError(error); console.error('[AGY Usage] profile listener:', service.profileError); }
    registerRoutes(router, service);
    console.log(`[AGY Usage] v${VERSION} loaded; transport: official agy -p; CLI ${service.cli.info.available ? service.cli.info.cliVersion : 'not found'}`);
}
export async function exit() { await service?.close(); await adapter?.close(); }
export default { init, exit, info };
