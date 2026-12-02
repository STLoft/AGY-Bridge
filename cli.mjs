import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { PRINT_PROMPT, fail, normalizeUsage, safeError } from './task.mjs';
import { IMAGE_PROMPT, collectGeneratedImage } from './images.mjs';

export async function findAgy(env = process.env, platform = process.platform) {
    const windows = platform === 'win32', p = windows ? path.win32 : path.posix;
    const override = env.ST_AGY_BIN;
    if (override) {
        if (!p.isAbsolute(override)) fail('ST_AGY_BIN에는 공식 CLI의 절대 경로를 입력하세요.', 503);
        await fs.access(override); return override;
    }
    const key = Object.keys(env).find(key => key.toLowerCase() === 'path');
    const dirs = String(env[key] || '').split(windows ? ';' : ':').filter(p.isAbsolute);
    if (windows) {
        if (env.LOCALAPPDATA) dirs.push(p.join(env.LOCALAPPDATA, 'agy', 'bin'));
        dirs.push(p.join(os.homedir(), 'AppData', 'Local', 'agy', 'bin'));
    } else dirs.push(p.join(os.homedir(), '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin');
    for (const directory of [...new Set(dirs)]) {
        const candidate = p.join(directory, windows ? 'agy.exe' : 'agy');
        try { if ((await fs.stat(candidate)).isFile()) return candidate; } catch { /* next directory */ }
    }
    return null;
}

function killOwnedProcess(child) {
    if (!child.pid || child.exitCode !== null) return;
    if (process.platform === 'win32') {
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false, stdio: 'ignore' });
        killer.on('error', () => { try { child.kill(); } catch {} });
        killer.on('close', code => { if (code) { try { child.kill(); } catch {} } });
    } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
        const force = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 1500);
        force.unref(); child.once('close', () => clearTimeout(force));
    }
}

export function runProcess(command, args, { cwd, env = process.env, signal, timeout = 20000, onEvent } = {}) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(Object.assign(new Error('요청이 취소되었습니다.'), { canceled: true }));
        const child = spawn(command, args, { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '', pending = '', failure = null, settled = false;
        const finish = (error, value) => {
            if (settled) return; settled = true;
            clearTimeout(timer); clearTimeout(killDeadline); signal?.removeEventListener('abort', abort);
            error ? reject(error) : resolve(value);
        };
        let killDeadline;
        const stop = error => {
            if (failure) return; failure = error; killOwnedProcess(child);
            killDeadline = setTimeout(() => finish(error), 8000); killDeadline.unref();
        };
        const abort = () => stop(Object.assign(new Error('요청이 취소되었습니다.'), { canceled: true }));
        const timer = setTimeout(() => stop(new Error('AGY 응답 시간이 초과되었습니다. 다시 실행하기 전에 요청 범위를 줄이세요.')), timeout);
        timer.unref(); signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
        function parse(line) {
            if (!onEvent || !line.trim()) return;
            let event; try { event = JSON.parse(line.replace(/^\uFEFF/, '')); } catch { return; }
            try { onEvent(event); } catch (error) { stop(error); }
        }
        child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
        child.stdout.on('data', chunk => {
            stdout += chunk;
            if (Buffer.byteLength(stdout) > 12 * 1024 * 1024) return stop(new Error('CLI 출력이 제한을 초과했습니다.'));
            pending += chunk;
            let newline;
            while ((newline = pending.indexOf('\n')) >= 0) { const line = pending.slice(0, newline); pending = pending.slice(newline + 1); parse(line); }
        });
        child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16000); });
        child.once('error', error => finish(error));
        child.once('close', code => {
            parse(pending);
            if (failure) return finish(failure);
            if (code !== 0) return finish(new Error(safeError(stderr || stdout || `AGY가 종료되었습니다 (${code}).`)));
            finish(null, { stdout, stderr, code });
        });
    });
}

export class AgyCli {
    constructor({ env = process.env, commandFactory, run = runProcess, artifactRoot = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain') } = {}) {
        this.env = { ...env }; this.commandFactory = commandFactory; this.run = run;
        this.info = { available: false, cliVersion: '', cliPath: '', error: '' };
        this.artifactRoot = artifactRoot;
    }
    async init() {
        const binary = await findAgy(this.env);
        if (!binary) { this.info.error = '공식 Antigravity CLI를 설치한 뒤 다시 확인하세요.'; return this.info; }
        this.binary = binary;
        try {
            const version = await this.invoke(['--version']);
            this.info = { available: true, cliPath: binary, cliVersion: version.stdout.trim().slice(0, 100), error: '' };
        } catch (error) { this.info = { available: false, cliPath: binary, cliVersion: '', error: safeError(error) }; }
        return this.info;
    }
    async invoke(args, options = {}) {
        if (!this.binary) throw new Error('공식 AGY CLI가 없습니다. 먼저 설치하세요.');
        const invocation = this.commandFactory ? this.commandFactory(args) : { command: this.binary, args };
        const childEnv = { ...this.env };
        // No legacy bridge token, API-key billing, or inherited provider key is handed to AGY.
        for (const key of ['AG_REFRESH_TOKEN', 'LOCAL_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS']) delete childEnv[key];
        return this.run(invocation.command, invocation.args, { ...options, env: childEnv });
    }
    async subscriptionMode() {
        const file = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
        let settings;
        try { settings = JSON.parse(await fs.readFile(file, 'utf8')); }
        catch (error) { if (error.code === 'ENOENT') return; throw new Error('AGY 설정을 확인하지 못했습니다. CLI에서 로그인 상태를 확인하세요.'); }
        if (settings.modelProvider === 'gemini' || (settings.gcp && Object.keys(settings.gcp).length)) {
            throw new Error('AGY가 API 키 또는 Google Cloud 결제로 설정되어 있습니다. 이 확장은 개인 구독 로그인만 사용합니다.');
        }
    }
    async models() {
        const { stdout } = await this.invoke(['models']);
        const result = [];
        for (const line of stdout.split(/\r?\n/)) {
            const match = line.trim().match(/^([a-zA-Z0-9][a-zA-Z0-9._/-]{0,160})\t+(.+)$/);
            if (match) result.push({ id: match[1], name: match[2] });
        }
        if (!result.length) throw new Error('CLI 모델 목록을 읽지 못했습니다. CLI 기본 모델로 실행하거나 공식 CLI를 확인하세요.');
        return result;
    }
    async quota() {
        await this.subscriptionMode();
        const { stdout } = await this.invoke(['usage', '--json']);
        let data; try { data = JSON.parse(stdout.trim()); } catch { throw new Error('CLI 잔량 응답을 해석하지 못했습니다. agy usage --json으로 확인하세요.'); }
        if (data.status && data.status !== 'SUCCESS') throw new Error(safeError(data.error || data.response || '공식 CLI의 계정 확인에 실패했습니다.'));
        return data;
    }
    async generate(task, { signal, onEvent = () => {} } = {}) {
        await this.subscriptionMode();
        const temporaryRoot = path.resolve(os.tmpdir());
        const directory = await fs.mkdtemp(path.join(temporaryRoot, 'st-agy-'));
        let terminal = null, streamed = '';
        const imageTask = task.kind === 'image', startedAt = Date.now(), conversationIds = new Set();
        const turn = new AbortController();
        const forwardAbort = () => turn.abort();
        signal?.addEventListener('abort', forwardAbort, { once: true });
        if (signal?.aborted) turn.abort();
        let upstreamError = null, inspectingError = false, finished = false;
        const inspectFailure = async () => {
            if (inspectingError || finished || turn.signal.aborted) return;
            inspectingError = true;
            try {
                const diagnostic = await fs.readFile(path.join(directory, 'cli.log'), 'utf8').catch(() => '');
                if (!finished && !signal?.aborted && /no capacity available/i.test(diagnostic)) {
                    upstreamError = new Error(safeError('No capacity available'));
                    turn.abort();
                }
            } finally { inspectingError = false; }
        };
        try {
            await fs.writeFile(path.join(directory, 'task.json'), JSON.stringify({ kind: task.kind, request: task.request, context: task.context }, null, 2), { mode: 0o600 });
            for (const [index, reference] of (task.references || []).entries()) await fs.writeFile(path.join(directory, `reference-${index + 1}.${reference.format}`), reference.data, { mode: 0o600 });
            const settings = { agentMode: '', toolPermission: 'request-review', allowNonWorkspaceAccess: false, useG1Credits: false,
                permissions: { deny: ['command(*)', 'write_file(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)'] } };
            await fs.writeFile(path.join(directory, 'session-settings.json'), JSON.stringify(settings), { mode: 0o600 });
            const args = ['-p', imageTask ? IMAGE_PROMPT : PRINT_PROMPT, '--output-format', 'stream-json', '--add-dir', directory, '--settings', path.join(directory, 'session-settings.json'), '--log-file', path.join(directory, 'cli.log'), '--disable-slash-commands', '--print-timeout', imageTask ? '10m' : '5m'];
            if (task.defaultModel !== 'agy-default') args.push('--model', task.defaultModel);
            if (task.thinkingLevel !== 'auto') args.push('--effort', task.thinkingLevel);
            if (task.schema) {
                const schemaPath = path.join(directory, 'output-schema.json');
                await fs.writeFile(schemaPath, JSON.stringify(task.schema), { mode: 0o600 });
                args.push('--json-schema', schemaPath);
            }
            try { await this.invoke(args, { cwd: directory, signal: turn.signal, timeout: imageTask ? 610000 : 310000, onEvent: event => {
                if (event.conversation_id) conversationIds.add(event.conversation_id);
                if (event.event === 'result') { terminal = event.result; onEvent({ type: 'activity', phase: 'finishing', text: '완료 응답 정리 중…' }); return; }
                const step = event.step_update;
                if (imageTask && step?.step_type === 'subagent') {
                    for (const child of step.subagent_info?.subagents || []) if (child.conversation_id) conversationIds.add(child.conversation_id);
                    onEvent({ type: 'activity', phase: 'image', text: '공식 AGY 이미지 생성 중…' });
                }
                if (event.event === 'step_update' && step?.step_type === 'error_message') void inspectFailure();
                if (event.event === 'step_update' && step?.step_type === 'agent_response' && typeof step.text_delta === 'string') {
                    if (!imageTask) { streamed += step.text_delta; onEvent({ type: 'delta', text: step.text_delta }); }
                } else if (event.event === 'step_update' && step?.step_type === 'tool') {
                    onEvent({ type: 'activity', text: 'AGY가 참고 자료를 읽는 중입니다.' });
                }
            } }); } catch (error) {
                if (upstreamError) throw upstreamError;
                if (!error.canceled) {
                    // The official event stream omits the underlying error-message text.
                    // Inspect only this task's own CLI log; never read global auth/session files.
                    const diagnostic = await fs.readFile(path.join(directory, 'cli.log'), 'utf8').catch(() => '');
                    const capacity = diagnostic.split(/\r?\n/).findLast(line => /no capacity available/i.test(line));
                    if (capacity) throw new Error(safeError(capacity));
                }
                throw error;
            }
            if (!terminal) throw new Error('CLI가 완료 결과를 반환하지 않았습니다. 부분 응답은 대화에 저장하지 않습니다.');
            if (terminal.status !== 'SUCCESS') throw new Error(safeError(terminal.error || `AGY 작업 상태: ${terminal.status || '알 수 없음'}`));
            const response = task.schema && terminal.structured_output !== undefined ? JSON.stringify(terminal.structured_output) : terminal.response;
            if (imageTask) {
                if (terminal.conversation_id) conversationIds.add(terminal.conversation_id);
                const image = await collectGeneratedImage({ artifactRoot: this.artifactRoot, conversationIds, workspace: directory, startedAt, response: response || '' });
                return { response: '이미지 생성 완료', images: [image], conversationId: String(terminal.conversation_id || ''), usage: normalizeUsage(terminal.usage) };
            }
            if (typeof response !== 'string' || !response.trim()) throw new Error('AGY가 빈 답변을 반환했습니다.');
            return { response, conversationId: String(terminal.conversation_id || ''), usage: normalizeUsage(terminal.usage), streamed };
        } finally {
            finished = true; signal?.removeEventListener('abort', forwardAbort);
            // Delete only the exact directory allocated above, never a caller-supplied path.
            const resolved = path.resolve(directory);
            if (path.dirname(resolved) === temporaryRoot && path.basename(resolved).startsWith('st-agy-')) {
                try { await fs.rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }
                catch {
                    // A CLI descendant can briefly retain the working directory on Windows.
                    // Erase owned task contents even if the empty directory is still locked.
                    for (const name of ['task.json', 'cli.log', 'output-schema.json', ...(task.references || []).map((reference, index) => `reference-${index + 1}.${reference.format}`)]) await fs.writeFile(path.join(resolved, name), '', { mode: 0o600 }).catch(() => {});
                }
            }
        }
    }
}
