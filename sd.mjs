import { IMAGE_MODEL, validateImageTask, pngBase64 } from './images.mjs';
import { fail } from './task.mjs';
const reply = (res, value) => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value));
};
async function readBody(req) {
    let size = 0; const chunks = [];
    for await (const chunk of req) { size += chunk.length; if (size > 24 * 1024 * 1024) fail('이미지 요청이 너무 큽니다.', 413); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail('JSON 요청이 필요합니다.'); }
}
export async function handleSd(adapter, req, res, url) {
    const route = url.pathname.slice('/sdapi/v1/'.length).replace(/\/+$/, '');
    if (req.method === 'GET') {
        const values = {
            options: { sd_model_checkpoint: IMAGE_MODEL, sd_vae: 'Automatic', CLIP_stop_at_last_layers: 1 },
            'sd-models': [{ title: IMAGE_MODEL, model_name: IMAGE_MODEL, filename: IMAGE_MODEL, hash: null }],
            samplers: [{ name: 'AGY', aliases: [], options: {} }], schedulers: [{ name: 'Automatic', label: 'Automatic' }],
            upscalers: [{ name: 'None', model_name: null, scale: 1 }], 'latent-upscale-modes': [], 'sd-vae': [{ model_name: 'Automatic', filename: 'Automatic' }],
            'sd-modules': [], embeddings: { loaded: {}, skipped: {} }, 'cmd-flags': {},
            progress: { progress: 0, eta_relative: 0, state: { job_count: adapter.imageControllers.size }, current_image: null, textinfo: adapter.imageControllers.size ? '공식 AGY 이미지 생성 중' : '' },
        };
        if (!(route in values)) fail('지원하지 않는 이미지 경로입니다.', 404);
        reply(res, values[route]); return;
    }
    if (req.method !== 'POST') fail('지원하지 않는 요청입니다.', 405);
    if (route === 'interrupt') { for (const controller of adapter.imageControllers) controller.abort(); reply(res, {}); return; }
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail('application/json 요청이 필요합니다.', 415);
    const body = await readBody(req);
    if (route === 'options') {
        if (body.sd_model_checkpoint && body.sd_model_checkpoint !== IMAGE_MODEL) fail('AGY 공식 이미지 생성 모델을 선택하세요.');
        reply(res, null); return;
    }
    if (!['txt2img', 'img2img'].includes(route)) fail('지원하지 않는 이미지 경로입니다.', 404);
    if (route === 'img2img' && !body.init_images?.length) fail('편집할 참고 이미지가 필요합니다.');
    const task = await validateImageTask(body, adapter.service.store.settings);
    if (adapter.queued >= 8) fail('대기 중인 요청이 많습니다.', 429);
    const controller = new AbortController(); adapter.controllers.add(controller); adapter.imageControllers.add(controller);
    const disconnect = () => { if (!res.writableEnded) controller.abort(); }; res.once('close', disconnect);
    try {
        adapter.queued++;
        const work = adapter.queue.then(() => {
            adapter.queued--;
            if (controller.signal.aborted) throw Object.assign(new Error('이미지 요청을 중지했습니다.'), { canceled: true });
            return adapter.service.execute(task, 'profile-images', { signal: controller.signal });
        });
        adapter.queue = work.catch(() => {});
        const result = await work;
        if (controller.signal.aborted) throw Object.assign(new Error('이미지 요청을 중지했습니다.'), { canceled: true });
        const image = result.images?.[0]; if (!image) fail('완성된 이미지가 없습니다.', 502);
        const png = await pngBase64(image);
        reply(res, { images: [png], parameters: { width: image.width, height: image.height },
            info: JSON.stringify({ width: image.width, height: image.height, seed: -1, sd_model_name: IMAGE_MODEL, backend: 'official-agy-image-generator' }) });
    } finally { res.off('close', disconnect); adapter.controllers.delete(controller); adapter.imageControllers.delete(controller); }
}
