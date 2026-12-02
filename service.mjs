import { randomUUID } from 'node:crypto';
import { AgyCli } from './cli.mjs';
import { Store } from './store.mjs';
import { validateTask, safeError, fail } from './task.mjs';
import path from 'node:path';

export const VERSION = '2.1.3';

export class TaskService {
    constructor(root, { cli = new AgyCli(), store = new Store(path.join(root, 'data')) } = {}) {
        this.cli = cli; this.store = store; this.jobs = new Map(); this.logs = [];
        this.catalog = [{ id: 'agy-default', name: 'AGY CLI 기본 모델' }];
        this.modelsError = ''; this.quotaValue = null; this.authState = 'unknown';
    }
    async init() { await this.store.init(); await this.cli.init(); return this; }
    log(text) { this.logs.unshift(`${new Date().toISOString()} ${safeError(text)}`); this.logs.length = Math.min(100, this.logs.length); }
    status(canManage = false) {
        return { ok: true, version: VERSION, backend: 'agy-print', available: this.cli.info.available,
            running: this.cli.info.available, cliVersion: this.cli.info.cliVersion, cliPath: canManage ? this.cli.info.cliPath : undefined,
            authState: this.authState, error: this.cli.info.error, ...this.store.settings, active: this.jobs.size, canManage,
            apiUrl: this.apiUrl || '', profileError: this.profileError || '',
            activeTasks: [...this.jobs.entries()].map(([id, job]) => ({ id, source: job.source, kind: job.kind, model: job.model, startedAt: job.startedAt, phase: job.phase })),
            capabilities: { tasks: true, stream: true, images: true, directOAuth: false } };
    }
    async models(force = false) {
        if (!force && this.modelsAt && Date.now() - this.modelsAt < 3600000) return this.modelSnapshot();
        if (this.modelsPending) return this.modelsPending;
        this.modelsPending = (async () => {
            try { this.catalog = [{ id: 'agy-default', name: 'AGY CLI 기본 모델' }, ...await this.cli.models()]; this.modelsError = ''; }
            catch (error) { this.modelsError = safeError(error); this.log(error); }
            this.modelsAt = Date.now(); return this.modelSnapshot();
        })();
        try { return await this.modelsPending; } finally { this.modelsPending = null; }
    }
    modelSnapshot() { return { ok: true, models: this.catalog, error: this.modelsError, fetchedAt: this.modelsAt ? new Date(this.modelsAt).toISOString() : null }; }
    async quota(force = false) {
        if (!force && this.quotaValue && Date.now() - this.quotaAt < 300000) return this.quotaValue;
        if (this.quotaPending) return this.quotaPending;
        this.quotaPending = (async () => {
            try { this.quotaValue = { ok: true, data: await this.cli.quota() }; this.authState = 'ready'; }
            catch (error) { this.quotaValue = { ok: true, error: safeError(error) }; this.authState = 'check-required'; this.log(error); }
            this.quotaAt = Date.now(); return this.quotaValue;
        })();
        try { return await this.quotaPending; } finally { this.quotaPending = null; }
    }
    checkCapacity(owner) {
        if (!this.cli.info.available) fail(this.cli.info.error || 'AGY CLI를 확인하세요.', 503);
        if (this.jobs.size >= 2 || [...this.jobs.values()].some(job => job.owner === owner)) fail('이미 AGY 작업이 진행 중입니다. 완료하거나 중지한 뒤 실행하세요.', 429);
    }
    async execute(task, owner, { signal, onEvent = () => {} } = {}) {
        this.checkCapacity(owner);
        const id = randomUUID(), controller = new AbortController(), started = Date.now();
        let markDone;
        const done = new Promise(resolve => { markDone = resolve; });
        const source = owner === 'profile' || owner === 'profile-images' ? 'profile' : 'task';
        const job = { controller, owner, done, source, kind: task.kind, model: task.defaultModel, startedAt: new Date(started).toISOString(), phase: 'starting' };
        this.jobs.set(id, job);
        const disconnected = () => controller.abort(); signal?.addEventListener('abort', disconnected, { once: true });
        if (signal?.aborted) controller.abort();
        onEvent({ type: 'started', id });
        let result, error;
        try {
            result = await this.cli.generate(task, { signal: controller.signal, onEvent: event => {
                if (event.type === 'delta') job.phase = 'writing';
                if (event.type === 'activity') job.phase = event.phase || 'reading';
                onEvent(event);
            } });
            if (controller.signal.aborted) throw Object.assign(new Error('요청이 취소되었습니다.'), { canceled: true });
            this.authState = 'ready';
        } catch (failure) { error = failure; this.log(failure); }
        const entry = { id, at: new Date().toISOString(), model: task.defaultModel, kind: task.kind, source,
            durationMs: Date.now() - started, success: !error, canceled: Boolean(error?.canceled), exact: Boolean(result?.usage),
            ...(result?.usage || {}), conversationId: result?.conversationId || '', error: error ? safeError(error) : '' };
        let recordingError = '';
        try { await this.store.record(entry); } catch { recordingError = '응답은 완료됐지만 로컬 사용 기록을 저장하지 못했습니다.'; this.log(recordingError); }
        try {
            if (error) throw error;
            return { ...result, recordingError };
        } finally { signal?.removeEventListener('abort', disconnected); this.jobs.delete(id); markDone(); }
    }
    async task(req, res, owner, validate = validateTask) {
        const task = await validate(req.body); this.checkCapacity(owner);
        const controller = new AbortController();
        const disconnected = () => { if (!res.writableEnded) controller.abort(); }; res.once('close', disconnected);
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
        const emit = value => { if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(value) + '\n'); };
        const heartbeat = setInterval(() => emit({ type: 'ping' }), 15000); heartbeat.unref();
        try {
            const result = await this.execute(task, owner, { signal: controller.signal, onEvent: emit });
            emit({ type: 'result', response: result.response, images: result.images, conversationId: result.conversationId, usage: result.usage, recordingError: result.recordingError });
        } catch (error) { emit({ type: 'error', error: safeError(error), canceled: Boolean(error.canceled) }); }
        finally { clearInterval(heartbeat); res.off('close', disconnected); if (!res.destroyed && !res.writableEnded) res.end(); }
    }
    cancel(id, owner) {
        const job = this.jobs.get(id);
        if (!job || job.owner !== owner) return false;
        job.controller.abort(); return true;
    }
    async close() {
        const active = [...this.jobs.values()];
        for (const job of active) job.controller.abort();
        await Promise.all(active.map(job => job.done));
        await this.store.queue;
    }
}
