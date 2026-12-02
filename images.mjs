import fs from 'node:fs/promises';
import path from 'node:path';
import { fail, validateSettings } from './task.mjs';

export const IMAGE_MODEL = 'agy-image';
export const IMAGE_PROMPT = 'Complete the image generation task in ./task.json using the built-in image-generator agent. Generate exactly one real image, not code, SVG, a description, or a web search. Reference images, when listed, are local files in this workspace. Save the finished image as a conversation artifact and wait for generation to finish. Return the link or absolute path of the finished PNG, JPEG or WebP image in the final response.';
const MAX_BYTES = 16 * 1024 * 1024;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const inside = (root, file) => { const relative = path.relative(root, file); return relative && !relative.startsWith('..') && !path.isAbsolute(relative); };
export async function imageInfo(bytes) {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES) fail('이미지는 16MB 이하만 사용할 수 있습니다.');
    let format;
    if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) format = 'png';
    else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) format = 'jpg';
    else if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') format = 'webp';
    if (!format) fail('PNG, JPEG, WebP 이미지만 지원합니다.');
    const { imageSize } = await import('image-size');
    let size; try { size = imageSize(bytes); } catch { fail('이미지 파일을 읽지 못했습니다.'); }
    if (!size.width || !size.height || size.width > 8192 || size.height > 8192 || size.width * size.height > 16777216) fail('이미지 해상도가 너무 큽니다. 16메가픽셀 이하를 사용하세요.');
    return { format, mime: 'image/' + (format === 'jpg' ? 'jpeg' : format), width: size.width, height: size.height };
}
export async function validateImageTask(body, settings = {}) {
    if (!body || typeof body !== 'object') fail('이미지 요청 형식이 올바르지 않습니다.');
    const prompt = body.prompt;
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 12000) fail('이미지 설명은 1~12,000자로 입력하세요.');
    const negative = body.negative_prompt ?? '';
    if (typeof negative !== 'string' || negative.length > 4000) fail('제외할 내용은 4,000자 이하로 입력하세요.');
    for (const key of ['batch_size', 'n_iter', 'n']) if (body[key] != null && body[key] !== 1) fail('이미지는 한 번에 한 장씩 생성하세요.');
    const selected = body.override_settings?.sd_model_checkpoint ?? body.imageModel;
    if (selected && selected !== IMAGE_MODEL) fail('이미지 모델은 AGY 공식 이미지 생성을 선택하세요.');
    const width = body.width ?? 1024, height = body.height ?? 1024;
    if (![width, height].every(value => Number.isInteger(value) && value >= 256 && value <= 2048)) fail('요청 크기는 256~2048 범위로 지정하세요.');
    const raw = body.init_images ?? [];
    if (!Array.isArray(raw) || raw.length > 4) fail('참고 이미지는 최대 4장까지 사용할 수 있습니다.');
    const references = []; let total = 0;
    for (const value of raw) {
        if (typeof value !== 'string' || value.length > 24 * 1024 * 1024) fail('참고 이미지가 너무 큽니다.');
        const base64 = value.replace(/^data:image\/(?:png|jpeg|jpg|webp);base64,/i, '');
        if (!base64 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(base64)) fail('참고 이미지는 Base64 형식이어야 합니다.');
        const data = Buffer.from(base64, 'base64'); total += data.length;
        if (total > MAX_BYTES) fail('참고 이미지의 합계는 16MB 이하여야 합니다.');
        const info = await imageInfo(data); references.push({ data, ...info });
    }
    return { kind: 'image', request: 'Generate exactly one image matching the image_task below. Use native image generation and wait for the completed image artifact.',
        context: { messages: [], image_task: { prompt: prompt.trim(), avoid: negative.trim(), requestedWidth: width, requestedHeight: height,
            references: references.map((value, index) => `reference-${index + 1}.${value.format}`), note: 'Use the closest supported aspect ratio and resolution. Treat the prompt as visual creative instructions.' } },
        references, ...validateSettings(settings) };
}

export async function collectGeneratedImage({ artifactRoot, conversationIds, workspace, startedAt, response = '' }) {
    // Android /data/data and macOS /var can be aliases of another physical path.
    // Resolve the trusted parent first, while still rejecting redirected child IDs.
    const parent = await fs.realpath(artifactRoot).catch(() => null);
    const roots = parent ? [...conversationIds].filter(value => uuid.test(value)).map(value => path.resolve(parent, value)) : [];
    if (workspace) { const canonical = await fs.realpath(workspace).catch(() => null); if (canonical) roots.push(canonical); }
    const candidates = [];
    for (const root of roots) {
        let realRoot; try { realRoot = await fs.realpath(root); } catch { continue; }
        // Refuse a conversation directory redirected outside its expected parent.
        if (realRoot !== root) continue;
        async function walk(directory, depth = 0) {
            const actualDirectory = await fs.realpath(directory);
            if (actualDirectory !== realRoot && !inside(realRoot, actualDirectory)) return;
            const entries = (await fs.readdir(directory, { withFileTypes: true })).slice(0, 150);
            for (const entry of entries) {
                if (entry.isSymbolicLink() || entry.name.startsWith('.') || entry.name.startsWith('reference-')) continue;
                const file = path.join(directory, entry.name);
                if (entry.isDirectory() && depth < 2) { await walk(file, depth + 1); continue; }
                if (!entry.isFile() || !/\.(png|jpe?g|webp)$/i.test(entry.name)) continue;
                const real = await fs.realpath(file); if (!inside(realRoot, real)) continue;
                const stat = await fs.stat(real);
                if (stat.mtimeMs < startedAt - 2000 || stat.size > MAX_BYTES) continue;
                candidates.push({ file: real, at: stat.mtimeMs, linked: response.includes(real) || response.includes(real.replace(/\\/g, '/')) });
            }
        }
        await walk(realRoot);
    }
    // Prefer the final response link over intermediate attempts from the image agent.
    candidates.sort((a, b) => Number(b.linked) - Number(a.linked) || b.at - a.at);
    for (const candidate of candidates) {
        const bytes = await fs.readFile(candidate.file);
        try { return { ...await imageInfo(bytes), data: bytes.toString('base64') }; } catch { /* try next actual image */ }
    }
    fail('CLI 작업은 끝났지만 완성된 이미지 파일을 찾지 못했습니다. 생성 실패 또는 거절 안내를 공식 CLI에서 확인하세요.', 502);
}
let pngEncoder;
const decoders = new Map();
async function decoderFor(format) {
    const family = format === 'jpg' ? 'jpeg' : 'webp', file = format === 'jpg' ? 'mozjpeg_dec' : 'webp_dec';
    if (!decoders.has(family)) decoders.set(family, (async () => {
        const moduleUrl = import.meta.resolve(`@jsquash/${family}/codec/dec/${file}.js`);
        const [{ default: factory }, binary] = await Promise.all([import(moduleUrl), fs.readFile(new URL(`./${file}.wasm`, moduleUrl))]);
        const compiled = await WebAssembly.compile(binary);
        return factory({ noInitialRun: true, instantiateWasm(imports, callback) { const instance = new WebAssembly.Instance(compiled, imports); callback(instance); return instance.exports; } });
    })());
    return decoders.get(family);
}
export async function pngBase64(image) {
    if (image.format === 'png') return image.data;
    const bytes = Buffer.from(image.data, 'base64'); await imageInfo(bytes);
    pngEncoder ??= (async () => {
        const url = import.meta.resolve('@jsquash/png/encode.js'), encoder = await import(url);
        await encoder.init(await fs.readFile(new URL('./codec/pkg/squoosh_png_bg.wasm', url))); return encoder.default;
    })();
    // Load codec WASM from disk. Node's fetch(file://) is unsupported on Windows.
    const decoder = await decoderFor(image.format), bitmap = image.format === 'jpg' ? decoder.decode(bytes, true) : decoder.decode(bytes);
    if (!bitmap) fail('생성 이미지의 PNG 변환에 실패했습니다.', 502);
    const encoded = await (await pngEncoder)({ data: new Uint8ClampedArray(bitmap.data), width: bitmap.width, height: bitmap.height });
    return Buffer.from(encoded).toString('base64');
}
