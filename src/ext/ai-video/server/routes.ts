import { generateImage, ImageGenerationError } from '../../../integrations/openai/images.js';
import { validImageOptions } from '../../../integrations/openai/image-options.js';
import { WriteError } from '../../../runtime/errors.js';
import { json, readBytes, readJson } from '../../../worker/http.js';
import { assetPattern } from '../model.js';
import { assetKey, listAssets, maxBytes, mime, storeImage } from './assets.js';
import { imageReferences } from './storage.js';

export type CanvasEnv = Env & { OPENAI_PLATFORM_API_KEY?: string };
const api = '/api/ext/ai-video/';
const invalid = () => new WriteError('INVALID_VIDEO_DATA', '图片请求字段无效');
const notFound = () => json({ code: 'IMAGE_NOT_FOUND', message: '图片不存在' }, 404);

export async function mediaRequest(request: Request, env: CanvasEnv, url: URL) {
  const route = url.pathname.slice(api.length);
  if (request.method === 'GET' && route === 'library') return json(await listAssets(env.MEDIA));
  if (request.method === 'GET' && route === 'library/references') {
    const filename = url.searchParams.get('filename');
    if (!filename || filename.includes('/')) throw invalid();
    return json(await imageReferences(env.DB, filename));
  }
  if (request.method === 'POST' && route === 'images') {
    const name = url.searchParams.get('name')?.split(/[\\/]/).pop();
    if (!name || name.length > 255) throw invalid();
    const bytes = await readBytes(request, maxBytes);
    const path = await storeImage(env.DB, env.MEDIA, bytes);
    return json({ path, name }, 201);
  }
  if (request.method === 'POST' && route === 'images/generate') {
    const input = await readJson(request);
    if (!input || typeof input !== 'object' || !('prompt' in input) || typeof input.prompt !== 'string'
      || !input.prompt.trim() || input.prompt.length > 20000) throw invalid();
    const options = 'options' in input ? input.options : undefined;
    if (options !== undefined && !validImageOptions(options)) throw invalid();
    let reference: File | undefined;
    if ('reference' in input) {
      const path = input.reference;
      if (typeof path !== 'string' || !assetPattern.test(path)) throw invalid();
      const original = await env.MEDIA.get(assetKey(path));
      if (!original) throw new WriteError('MISSING_IMAGE', '参考图片不存在，请重新上传');
      reference = new File([await original.arrayBuffer()], path.slice(7), { type: mime[path.split('.').pop() as keyof typeof mime] });
    }
    try {
      const bytes = await generateImage(env.OPENAI_PLATFORM_API_KEY, { prompt: input.prompt, options, reference, signal: request.signal });
      request.signal.throwIfAborted();
      const path = await storeImage(env.DB, env.MEDIA, bytes);
      return json({ path, name: path.slice(7) }, 201);
    } catch (error) {
      if (error instanceof ImageGenerationError) return json({ code: 'IMAGE_GENERATION_FAILED', message: error.message }, 502);
      throw error;
    }
  }
  if (request.method === 'GET' && assetPattern.test(route)) {
    const object = await env.MEDIA.get(assetKey(route));
    if (!object) return notFound();
    const headers = { 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (url.searchParams.get('thumbnail') === '1') {
      try {
        const thumb = await env.IMAGES.input(object.body).transform({ width: 512, height: 320, fit: 'scale-down' }).output({ format: 'image/webp', quality: 75 });
        return new Response(thumb.response().body, { headers: { ...headers, 'Content-Type': 'image/webp' } });
      } catch { return json({ code: 'INVALID_IMAGE', message: '无法读取参考图片' }, 422); }
    }
    return new Response(object.body, { headers: { ...headers, 'Content-Type': mime[route.split('.').pop() as keyof typeof mime] } });
  }
  return notFound();
}
