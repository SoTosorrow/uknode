import { defaultImageModel, type ImageOptions } from './image-options.js';

export class ImageGenerationError extends Error {}

export async function generateImage(key: string | undefined, input: {
  prompt: string; reference?: File; options?: ImageOptions; signal: AbortSignal;
}): Promise<Uint8Array<ArrayBuffer>> {
  if (!key) throw new ImageGenerationError('请在 Worker Secret 中配置 OPENAI_PLATFORM_API_KEY');
  const fields = { ...input.options, model: input.options?.model ?? defaultImageModel, prompt: input.prompt.trim(), output_format: 'png' };
  const headers = new Headers({ Authorization: 'Bearer ' + key });
  let body: FormData | string;
  if (input.reference) {
    body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.set(name, value);
    body.set('image', input.reference);
  } else {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(fields);
  }
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(300_000)]);
  try {
    const response = await fetch('https://api.openai.com/v1/images/' + (input.reference ? 'edits' : 'generations'),
      { method: 'POST', headers, body, signal, redirect: 'manual' });
    if (!response.ok) {
      const problem = await response.json().catch(() => null) as { error?: { code?: string } } | null;
      const code = problem?.error?.code;
      if (code === 'insufficient_quota' || code === 'billing_hard_limit_reached') throw new ImageGenerationError('OpenAI 账户可用额度不足');
      if (code === 'moderation_blocked' || code === 'content_policy_violation') throw new ImageGenerationError('OpenAI 拒绝了此次生成内容，请调整提示词或参考图');
      if (code === 'model_not_found') throw new ImageGenerationError('配置的 OpenAI 图片模型不可用');
      if (response.status === 401 || response.status === 403) throw new ImageGenerationError('OpenAI 未授权，请检查服务端密钥和模型权限');
      if (response.status === 429) throw new ImageGenerationError('OpenAI 额度不足或请求过于频繁');
      throw new ImageGenerationError('OpenAI 未接受此次生图请求');
    }
    const payload = await response.json() as { data?: { b64_json?: string }[] };
    const encoded = payload.data?.[0]?.b64_json;
    if (!encoded) throw new ImageGenerationError('OpenAI 未返回图片');
    if (encoded.length > Math.ceil(20 * 1024 * 1024 / 3) * 4) throw new ImageGenerationError('生成图片超过 20 MB');
    // Decode in blocks so an edit with a large reference does not need a
    // second full-size binary string as well as the response and output buffer.
    const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
    const bytes = new Uint8Array(Math.floor(encoded.length * 3 / 4) - padding);
    let offset = 0;
    for (let start = 0; start < encoded.length; start += 65536) {
      const block = atob(encoded.slice(start, start + 65536));
      for (let i = 0; i < block.length; i++) bytes[offset++] = block.charCodeAt(i);
    }
    return bytes;
  } catch (error) {
    if (error instanceof ImageGenerationError) throw error;
    throw new ImageGenerationError(signal.aborted ? '图片生成已中止或超时' : '无法从 OpenAI 获取图片');
  }
}
