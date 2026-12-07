import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { nanoid } from 'nanoid';
import sharp from 'sharp';
import { getPlatformProxy } from 'wrangler';
import { mediaRequest } from '../src/ext/ai-video/server/routes.ts';
import { createProject, applyBatch, readGraph } from '../src/worker/graph.ts';

test('Worker image flows use R2, D1 transactions, full-resolution edit input and the platform secret', async t => {
  const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
  t.after(() => platform.dispose());
  const env = { DB: platform.env.DB, MEDIA: platform.env.MEDIA, IMAGES: platform.env.IMAGES };
  for (const f of (await readdir('migrations-d1')).filter(n => n.endsWith('.sql')).sort()) {
    const sql = await readFile('migrations-d1/' + f, 'utf8');
    await env.DB.batch(sql.split('--> statement-breakpoint').map(s => env.DB.prepare(s.trim())));
  }
  const call = (route, init) => {
    const url = new URL('https://example.test/api/ext/ai-video/' + route);
    return mediaRequest(new Request(url, init), env, url);
  };
  const png = await sharp({ create: { width: 900, height: 450, channels: 3, background: '#4f679a' } }).png().toBuffer();
  const upload = async name => (await call('images?name=' + name, { method: 'POST', body: png })).json();
  const [a, b] = await Promise.all([upload('first.png'), upload('renamed.png')]);
  assert.equal(a.path, b.path);
  assert.deepEqual((await (await call('library')).json()).files, [a.path.slice(7)]);
  assert.deepEqual(Buffer.from(await (await call(a.path)).arrayBuffer()), png);
  await assert.rejects(call('images?name=x.png', { method: 'POST', body: 'invalid' }), { code: 'INVALID_IMAGE' });
  await assert.rejects(call('images?name=x.png', { method: 'POST', headers: { 'Content-Length': String(20*1024*1024+1) }, body: 'x' }), { code: 'BODY_TOO_LARGE' });

  const next = await sharp(png).negate().png().toBuffer();
  const upstream = [];
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (!String(url).startsWith('https://api.openai.com/')) return realFetch(url, init);
    assert.equal(init.headers.get('Authorization'), 'Bearer fixture-key');
    assert.equal(init.redirect, 'manual');
    upstream.push([url, init.body]);
    return Response.json({ data: [{ b64_json: next.toString('base64') }] });
  });
  const generate = input => call('images/generate', { method: 'POST', body: JSON.stringify(input) });
  const missing = await generate({ prompt: 'morning' });
  assert.equal(missing.status, 502);
  assert.match((await missing.json()).message, /OPENAI_PLATFORM_API_KEY/);
  env.OPENAI_PLATFORM_API_KEY = 'fixture-key';
  const generated = await (await generate({ prompt: 'morning' })).json();
  const edited = await (await generate({ prompt: 'dusk', reference: a.path, options: { size: '1344x896' } })).json();
  assert.equal(edited.path, generated.path);
  assert.match(upstream[0][0], /generations$/);
  assert.match(upstream[1][0], /edits$/);
  assert.equal(JSON.parse(upstream[0][1]).model, 'gpt-image-2.5-flare');
  assert.equal(upstream[1][1].get('size'), '1344x896');
  assert.deepEqual(Buffer.from(await upstream[1][1].get('image').arrayBuffer()), png);
  await assert.rejects(generate({ prompt: 'x', reference: 'assets/missing00001.png' }), { code: 'MISSING_IMAGE' });
  const project = await createProject(env.DB, '影片', 'ai-video');
  const node = nanoid(12), prompt = nanoid(12), output = nanoid(12);
  const write = (rev, changes) => applyBatch(env.DB, project.id, { batchId: nanoid(12), expectedRevision: rev, changes }, env.MEDIA);
  const put = id => ({ type: 'node.put', node: { id } });
  const attach = (nodeId,data) => ({ type: 'attachment.put', attachment: { namespace: 'ai-video', nodeId, data } });
  const history = [{ ...edited, source:'generated' }, { ...a, source:'upload' }];
  const picture = { kind:'image', ...edited, history, prompt:'dusk', options: { size:'1344x896' } };
  await write(0,[put(node),put(prompt),put(output),attach(node,picture),attach(prompt,{kind:'prompt',text:'run'}),
    attach(output,{kind:'output',outputFilename:'shot',steps:15,inputOrder:[prompt,node]})]);
  const state = await readGraph(env.DB,project.id);
  assert.equal(state.attachments.length, 3);
  assert.deepEqual(state.attachments.find(x=>x.nodeId===node).data,picture);
  const refs = async path => (await call('library/references?filename='+path.slice(7))).json();
  assert.equal((await refs(a.path))[0].usage,'history');
  assert.equal((await refs(edited.path))[0].usage,'current');
  await write(1,[{type:'node.delete',id:node}]);
  assert.equal((await refs(a.path)).length,0);
  await write(2,[put(node),attach(node,picture)]);
  const bad = { ...a,path:'assets/missing00001.png' };
  await assert.rejects(write(3,[put(nanoid(12)),attach(node,{kind:'image',...bad,history:[{...bad,source:'upload'}]})]),{code:'MISSING_IMAGE'});
  assert.equal((await readGraph(env.DB,project.id)).revision,3);
  assert.deepEqual(Buffer.from(await (await call(a.path)).arrayBuffer()),png);
});
