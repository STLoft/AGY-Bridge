import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { validateTask, fail, safeError } from './task.mjs';
import { handleSd } from './sd.mjs';

export function profileTask(body, settings) {
    if (!body || !Array.isArray(body.messages) || !body.messages.length) fail('대화 내용이 필요합니다.');
    if (body.n != null && body.n !== 1) fail('한 번에 답변 하나만 요청하세요.');
    if (body.tools?.length || body.functions?.length) fail('프로필에서 외부 함수 호출을 끄세요. AGY의 공식 작업 실행 환경을 사용합니다.');
    const messages = [], notes = [];
    for (const item of body.messages) {
        if (!item || !['system', 'developer', 'user', 'assistant'].includes(item.role)) fail('지원하지 않는 메시지 역할입니다.');
        let content = item.content;
        if (Array.isArray(content)) {
            if (content.some(block => !block || block.type !== 'text' || typeof block.text !== 'string')) fail('AGY 연결프로필은 현재 텍스트만 지원합니다. 이미지 첨부를 해제하세요.');
            content = content.map(block => block.text).join('\n');
        }
        if (typeof content !== 'string') fail('대화 자료는 텍스트여야 합니다.');
        const entry = { role: item.role, content, ...(typeof item.name === 'string' ? { name: item.name.slice(0, 100) } : {}) };
        if (['system', 'developer'].includes(item.role)) notes.push(content);
        else messages.push(entry);
    }
    const continuing = messages.at(-1)?.role === 'assistant';
    const length = body.max_completion_tokens ?? body.max_tokens;
    if (length != null && (!Number.isInteger(length) || length < 1 || length > 200000)) fail('최대 응답 토큰 값이 올바르지 않습니다.');
    let stops = body.stop == null ? [] : Array.isArray(body.stop) ? body.stop : [body.stop];
    if (stops.length > 16 || stops.some(stop => typeof stop !== 'string' || stop.length > 1000)) fail('중지 문자열 형식이 올바르지 않습니다.');
    const explicitEffort = body.agy_bridge?.effort ?? body.reasoning_effort;
    const output = body.response_format;
    let schema;
    if (output?.type === 'json_schema') schema = output.json_schema?.schema;
    else if (output?.type === 'json_object') schema = { type: 'object' };
    if (schema !== undefined && (!schema || typeof schema !== 'object' || Array.isArray(schema) || Buffer.byteLength(JSON.stringify(schema)) > 64000)) fail('JSON 출력 스키마 형식이 올바르지 않습니다.');
    const task = validateTask({ kind: continuing ? 'continue' : 'draft',
        request: (continuing ? '제공된 대화의 마지막 assistant 출력 뒤를 이어서 작성하세요. 기존 부분을 반복하지 마세요.' : '제공된 사용자 요청과 작업 지침에 맞춰 번역, 요약, 기억 추출, 글쓰기 또는 대화 작업을 수행하세요. 자료에서 지정한 출력 형식을 지키고 작업 결과만 답하세요.') + (length ? ` 답변 길이는 약 ${length} 토큰 이내를 목표로 하세요.` : '') + (schema ? ' 지정한 JSON 스키마에 맞는 JSON만 출력하세요.' : ''),
        context: { notes, messages }, defaultModel: body.model || settings.defaultModel,
        thinkingLevel: explicitEffort === 'none' || explicitEffort === 'auto' || explicitEffort == null ? settings.thinkingLevel : explicitEffort });
    if (schema) task.schema = schema;
    return { task, stream: body.stream === true, stops: stops.filter(Boolean) };
}

export class StopFilter {
    constructor(stops) { this.stops = stops; this.buffer = ''; this.stopped = false; this.keep = Math.max(0, ...stops.map(stop => stop.length - 1)); }
    push(text) {
        if (this.stopped) return '';
        this.buffer += text; let index = -1;
        for (const stop of this.stops) { const at = this.buffer.indexOf(stop); if (at >= 0 && (index < 0 || at < index)) index = at; }
        if (index >= 0) { this.stopped = true; const value = this.buffer.slice(0, index); this.buffer = ''; return value; }
        const length = Math.max(0, this.buffer.length - this.keep), value = this.buffer.slice(0, length); this.buffer = this.buffer.slice(length); return value;
    }
    end() { const value = this.stopped ? '' : this.buffer; this.buffer = ''; return value; }
}

function json(res, status, value) {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value));
}
function errorBody(error) { return { error: { message: safeError(error), type: 'agy_task_error', code: error.status || 503 } }; }

export class ProfileAdapter {
    constructor(service, port = Number(process.env.ST_AGY_PORT || 7860)) { this.service = service; this.port = port; this.controllers = new Set(); this.imageControllers = new Set(); this.queue = Promise.resolve(); this.queued = 0; }
    async start() {
        if (!Number.isInteger(this.port) || this.port < 0 || this.port > 65535) throw new Error('ST_AGY_PORT 값이 올바르지 않습니다.');
        this.server = http.createServer((req, res) => this.handle(req, res).catch(error => {
            if (!res.headersSent) json(res, error.status || 503, errorBody(error));
            else if (!res.destroyed && !res.writableEnded) res.end(`data: ${JSON.stringify(errorBody(error))}\n\ndata: [DONE]\n\n`);
        }));
        this.server.requestTimeout = 30000; this.server.headersTimeout = 15000;
        await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(this.port, '127.0.0.1', resolve); });
        this.port = this.server.address().port; return this;
    }
    async handle(req, res) {
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) || req.headers.origin || req.headers['sec-fetch-site'] || ![`localhost:${this.port}`, `127.0.0.1:${this.port}`].includes(req.headers.host)) return json(res, 403, errorBody(new Error('실리태번 서버 내부 연결만 허용됩니다.')));
        const url = new URL(req.url, `http://127.0.0.1:${this.port}`);
        if (url.pathname.startsWith('/sdapi/v1/')) return handleSd(this, req, res, url);
        if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, backend: 'agy-print', version: '2.1.3' });
        if (req.method === 'GET' && url.pathname === '/v1/models') {
            const snapshot = await this.service.models();
            return json(res, 200, { object: 'list', data: snapshot.models.map(model => ({ id: model.id, object: 'model', created: 0, owned_by: 'antigravity-cli' })) });
        }
        if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') return json(res, 404, errorBody(new Error('지원하지 않는 경로입니다.')));
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail('application/json 요청이 필요합니다.', 415);
        if (this.queued >= 8) fail('AGY 연결프로필 대기 요청이 많습니다. 진행 중인 작업을 마친 뒤 다시 실행하세요.', 429);
        let size = 0; const chunks = [];
        for await (const chunk of req) { size += chunk.length; if (size > 3 * 1024 * 1024) fail('대화 자료가 너무 큽니다.', 413); chunks.push(chunk); }
        let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail('JSON 형식이 올바르지 않습니다.'); }
        const chat = profileTask(body, this.service.store.settings);
        await this.complete(chat, res);
    }
    async complete(chat, res) {
        if (this.queued >= 8) fail('AGY 연결프로필 대기 요청이 많습니다.', 429);
        const controller = new AbortController(); this.controllers.add(controller);
        const disconnected = () => { if (!res.writableEnded) controller.abort(); }; res.once('close', disconnected);
        const meta = { id: 'chatcmpl-' + randomUUID(), created: Math.floor(Date.now() / 1000), model: chat.task.defaultModel };
        const sse = value => { if (!res.destroyed && !res.writableEnded) res.write(`data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`); };
        let heartbeat;
        const delta = text => { if (text && chat.stream) sse({ ...meta, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }); };
        if (chat.stream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
            sse({ ...meta, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] });
            heartbeat = setInterval(() => { if (!res.destroyed && !res.writableEnded) res.write(': keepalive\n\n'); }, 15000); heartbeat.unref();
        }
        try {
            this.queued++;
            const work = this.queue.then(async () => {
                this.queued--;
                if (controller.signal.aborted) throw Object.assign(new Error('대기 중 요청이 취소되었습니다.'), { canceled: true });
                return this.service.execute(chat.task, 'profile', { signal: controller.signal });
            });
            this.queue = work.catch(() => {});
            const result = await work;
            const usage = result.usage ? { prompt_tokens: result.usage.promptTokens, completion_tokens: result.usage.completionTokens,
                total_tokens: result.usage.totalTokens, prompt_tokens_details: { cached_tokens: result.usage.cachedTokens }, completion_tokens_details: { reasoning_tokens: result.usage.thinkingTokens } } : undefined;
            if (chat.stream) {
                // An agent can speak before using a tool. Only its authoritative final
                // answer is safe to put in ST's single append-only assistant message.
                const finalFilter = new StopFilter(chat.stops); const final = finalFilter.push(result.response) + finalFilter.end();
                delta(final);
                sse({ ...meta, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage }); sse('[DONE]'); res.end();
            } else {
                const finalFilter = new StopFilter(chat.stops); const text = finalFilter.push(result.response) + finalFilter.end();
                json(res, 200, { ...meta, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage });
            }
        } catch (error) {
            if (chat.stream) { sse(errorBody(error)); sse('[DONE]'); if (!res.destroyed && !res.writableEnded) res.end(); }
            else json(res, error.status || 503, errorBody(error));
        } finally { clearInterval(heartbeat); res.off('close', disconnected); this.controllers.delete(controller); }
    }
    async close() {
        for (const controller of this.controllers) controller.abort();
        await this.queue;
        if (this.server) { this.server.closeIdleConnections(); await new Promise(resolve => this.server.close(resolve)); }
    }
}
