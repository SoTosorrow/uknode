import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { nanoid } from 'nanoid';
import { getPlatformProxy } from 'wrangler';
import { applyBatch, createProject, readGraph } from '../src/worker/graph.ts';

test('D1 commits one concurrent writer, replays receipts and rolls back an invalid or cross-project batch', async t => {
  const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
  t.after(() => platform.dispose());
  const db = platform.env.DB;
  for (const name of (await readdir('migrations-d1')).filter(n => n.endsWith('.sql')).sort()) {
    const migration = await readFile('migrations-d1/' + name, 'utf8');
    await db.batch(migration.split('--> statement-breakpoint').map(sql => db.prepare(sql.trim())));
  }
  const project = await createProject(db, '测试画布');
  const other = await createProject(db, '另一个项目');
  const id = () => nanoid(12);
  const put = nodeId => ({ type: 'node.put', node: { id: nodeId } });
  const batch = (expectedRevision, changes) => ({ expectedRevision, changes, batchId: id() });
  const competing = [batch(0, [put(id())]), batch(0, [put(id())])];
  const results = await Promise.allSettled(competing.map(change => applyBatch(db, project.id, change)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'REVISION_CONFLICT');
  const first = competing[results.findIndex(r => r.status === 'fulfilled')];
  const nodeId = first.changes[0].node.id;
  const second = batch(1, [{ type: 'layout.put', layout: { nodeId, x: 10, y: 20 } }]);
  const receipts = await Promise.all([applyBatch(db, project.id, second), applyBatch(db, project.id, second)]);
  assert.deepEqual(receipts[0], receipts[1]);
  assert.deepEqual(await applyBatch(db, project.id, first), { revision: 1, batchId: first.batchId });

  const before = await readGraph(db, project.id);
  assert.equal(before.revision, 2);
  assert.deepEqual(before.nodes, [{ id: nodeId }]);
  assert.deepEqual(before.layouts, [{ nodeId, x: 10, y: 20 }]);
  const failed = batch(2, [put(id()), { type: 'edge.put', edge: { id: id(), source: nodeId, target: id(), directed: true } }]);
  await assert.rejects(applyBatch(db, project.id, failed), { code: 'MISSING_NODE' });
  assert.deepEqual(await readGraph(db, project.id), before);
  await assert.rejects(applyBatch(db, other.id, batch(0, [put(id()), { type: 'node.delete', id: nodeId }])), { code: 'PROJECT_BOUNDARY' });
  assert.equal((await readGraph(db, other.id)).revision, 0);
  assert.deepEqual(await readGraph(db, project.id), before);

  const members = Array.from({ length: 600 }, id);
  await applyBatch(db, project.id, batch(2, members.map(put)));
  await applyBatch(db, project.id, batch(3, members.map((id, x) => ({ type: 'layout.put', layout: { nodeId: id, x, y: -x } }))));
  const after = await readGraph(db, project.id);
  assert.equal(after.layouts.length, 601);
  assert.equal(after.revision, 4);
});
