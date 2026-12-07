import { WriteError } from '../runtime/errors.js';

export function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

// Enforce the limit even when a browser or proxy omits Content-Length.
export async function readBytes(request: Request, limit: number) {
  const tooLarge = () => new WriteError('BODY_TOO_LARGE', '请求超过 ' + limit / 1024 / 1024 + ' MB');
  if (Number(request.headers.get('Content-Length')) > limit) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw new WriteError('INVALID_BODY', '请求内容为空');
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) { void reader.cancel(); throw tooLarge(); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export async function readJson(request: Request): Promise<unknown> {
  const bytes = await readBytes(request, 5 * 1024 * 1024);
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new WriteError('INVALID_BATCH', '提交内容不符合接口定义，修改仍保留在本页'); }
}
