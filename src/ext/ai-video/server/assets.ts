import { nanoid } from 'nanoid';
import { WriteError } from '../../../runtime/errors.js';

export const maxBytes = 20 * 1024 * 1024;
export const assetKey = (path: string) => 'ai-canvas/' + path;
export const mime = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' } as const;
export function imageFormat(bytes: Uint8Array) {
  if ([137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v)) return 'png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
  const signature = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (signature(0) === 'RIFF' && signature(8) === 'WEBP') return 'webp';
  throw new WriteError('INVALID_IMAGE', '仅支持 PNG、JPEG、WebP 图片');
}

export async function storeImage(db: D1Database, bucket: R2Bucket, bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.byteLength > maxBytes) throw new WriteError('BODY_TOO_LARGE', '图片不能超过 20 MB');
  const ext = imageFormat(bytes);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const digest = Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join('');
  // Reserve one key per digest before writing R2. A failed upload can refill
  // the same key. References become usable only after the object is present.
  const [, match] = await db.batch<{ path: string }>([
    db.prepare(`INSERT INTO ext_ai_video_image_files(path,digest,modified_at)
      SELECT ?1,?2,?3 WHERE NOT EXISTS (SELECT 1 FROM ext_ai_video_image_files WHERE digest=?2)`)
      .bind(`assets/${nanoid(12)}.${ext}`, digest, Date.now()),
    db.prepare('SELECT path FROM ext_ai_video_image_files WHERE digest=? ORDER BY path LIMIT 1').bind(digest),
  ]);
  const path = match.results[0].path;
  await bucket.put(assetKey(path), bytes, { onlyIf: { etagDoesNotMatch: '*' }, sha256: hash, httpMetadata: { contentType: mime[ext] } });
  return path;
}

export async function listAssets(bucket: R2Bucket) {
  const prefix = assetKey('assets/');
  const files: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, delimiter: '/', cursor });
    for (const object of page.objects) if (object.key.length > prefix.length) files.push(object.key.slice(prefix.length));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { directory: prefix, files: files.sort() };
}
