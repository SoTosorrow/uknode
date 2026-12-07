import validBatch from '../../.wrangler/generated/batch.cjs';
import { WriteError } from '../runtime/errors.js';
import { listProjects, createProject, readGraph, applyBatch } from './graph.js';

import { json, readJson } from './http.js';
import { mediaRequest, type CanvasEnv } from '../ext/ai-video/server/routes.js';

const invalid = () => new WriteError('INVALID_BATCH', '提交内容不符合接口定义，修改仍保留在本页');
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const origin = request.headers.get('Origin');
    if ((origin && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
      return json({ code: 'FORBIDDEN_ORIGIN', message: '仅接受本站页面请求' }, 403);
    }
    try {
      if (url.pathname.startsWith('/api/ext/ai-video/')) return await mediaRequest(request, env, url);
      if (url.pathname === '/api/projects') {
        if (request.method === 'GET') return json(await listProjects(env.DB));
        if (request.method === 'POST') {
          const input = await readJson(request);
          if (!input || typeof input !== 'object' || !('name' in input) || typeof input.name !== 'string'
            || !('business' in input) || Object.keys(input).length !== 2) throw invalid();
          if (typeof input.business !== 'string') throw invalid();
          return json(await createProject(env.DB, input.name, input.business), 201);
        }
      }
      const project = /^\/api\/projects\/([^/]+)\/(graph|changes)$/.exec(url.pathname);
      if (project?.[2] === 'graph' && request.method === 'GET') return json(await readGraph(env.DB, project[1]));
      if (project?.[2] === 'changes' && request.method === 'POST') {
        const input = await readJson(request);
        if (!validBatch(input)) throw invalid();
        return json(await applyBatch(env.DB, project[1], input, env.MEDIA));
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
} satisfies ExportedHandler<CanvasEnv>;
