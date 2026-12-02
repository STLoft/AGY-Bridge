import fs from 'node:fs/promises';
import path from 'node:path';
import { validateSettings } from './task.mjs';

export class Store {
    constructor(directory) { this.directory = directory; this.queue = Promise.resolve(); this.value = { settings: validateSettings({}), history: [], since: new Date().toISOString() }; }
    async init() {
        await fs.mkdir(this.directory, { recursive: true });
        try {
            const saved = JSON.parse(await fs.readFile(path.join(this.directory, 'cli-state.json'), 'utf8'));
            this.value = { ...this.value, ...saved, settings: validateSettings(saved.settings || {}), history: Array.isArray(saved.history) ? saved.history.slice(0, 1000) : [] };
        } catch (error) { if (error.code !== 'ENOENT') throw new Error('AGY 로컬 사용 기록을 읽지 못했습니다. 기존 파일을 확인하세요.'); }
        return this;
    }
    get settings() { return this.value.settings; }
    mutate(update) {
        const operation = this.queue.then(async () => {
            const next = update(structuredClone(this.value));
            const temporary = path.join(this.directory, 'cli-state.json.tmp');
            await fs.writeFile(temporary, JSON.stringify(next, null, 2), { mode: 0o600 });
            await fs.rename(temporary, path.join(this.directory, 'cli-state.json'));
            this.value = next;
        });
        this.queue = operation.catch(() => {}); return operation;
    }
    saveSettings(value) { return this.mutate(state => ({ ...state, settings: validateSettings({ ...state.settings, ...value }) })); }
    record(value) { return this.mutate(state => ({ ...state, history: [value, ...state.history].slice(0, 1000) })); }
    reset() { return this.mutate(state => ({ ...state, since: new Date().toISOString(), history: [] })); }
    usage() { return { ok: true, since: this.value.since, history: this.value.history, settings: this.settings }; }
}
