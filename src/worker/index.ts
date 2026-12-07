import validBatch from '../../.wrangler/generated/batch.cjs';
import { WriteError } from '../runtime/errors.js';
import { listProjects, createProject, readGraph, applyBatch } from './graph.js';

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}
const invalid = () => new WriteError('INVALID_BATCH', '提交内容不符合接口定义，修改仍保留在本页');
async function body(request: Request): Promise<unknown> {
  const limit = 5 * 1024 * 1024;
  if (Number(request.headers.get('Content-Length')) > limit) throw new WriteError('BODY_TOO_LARGE', '提交内容超过 5 MB');
  const reader = request.body?.getReader();
  if (!reader) throw invalid();
  const decoder = new TextDecoder();
  let text = '', length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) { void reader.cancel(); throw new WriteError('BODY_TOO_LARGE', '提交内容超过 5 MB'); }
    text += decoder.decode(value, { stream: true });
  }
  try { return JSON.parse(text + decoder.decode()); } catch { throw invalid(); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const origin = request.headers.get('Origin');
    if ((origin && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
      return json({ code: 'FORBIDDEN_ORIGIN', message: '仅接受本站页面请求' }, 403);
    }
    try {
      if (url.pathname === '/api/projects') {
        if (request.method === 'GET') return json(await listProjects(env.DB));
        if (request.method === 'POST') {
          const input = await body(request);
          if (!input || typeof input !== 'object' || !('name' in input) || typeof input.name !== 'string'
            || !('business' in input) || Object.keys(input).length !== 2) throw invalid();
          if (input.business !== 'basic') throw new WriteError('UNKNOWN_EXTENSION', '此版本仅开放普通画布');
          return json(await createProject(env.DB, input.name), 201);
        }
      }
      const project = /^\/api\/projects\/([^/]+)\/(graph|changes)$/.exec(url.pathname);
      if (project?.[2] === 'graph' && request.method === 'GET') return json(await readGraph(env.DB, project[1]));
      if (project?.[2] === 'changes' && request.method === 'POST') {
        const input = await body(request);
        if (!validBatch(input)) throw invalid();
        return json(await applyBatch(env.DB, project[1], input));
      }
      return json({ code: 'NOT_FOUND', message: '接口不存在' }, 404);
    } catch (error) {
      if (error instanceof WriteError) {
        const status = error.code === 'REVISION_CONFLICT' ? 409 : error.code === 'PROJECT_NOT_FOUND' ? 404 : error.code === 'BODY_TOO_LARGE' ? 413 : 400;
        return json({ code: error.code, message: error.message }, status);
      }
      console.error(error);
      return json({ code: 'REQUEST_FAILED', message: '保存服务发生错误，请重试' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
