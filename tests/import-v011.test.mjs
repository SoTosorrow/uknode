import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import SQLite from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { getPlatformProxy } from 'wrangler';
import { importBackup } from '../scripts/import-v011.mjs';
import { readGraph } from '../src/worker/graph.ts';

test('v0.11 WAL backup imports complete graphs and image history; retries verify both stores', async t => {
  const source = await mkdtemp(join(tmpdir(), 'uknode-import-test-'));
  t.after(() => rm(source, { recursive: true, force: true }));
  const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
  t.after(() => platform.dispose());
  const { DB, MEDIA } = platform.env;
  for (const filename of (await readdir('migrations-d1')).filter(f => f.endsWith('.sql')).sort()) {
    const sql = await readFile('migrations-d1/' + filename,'utf8');
    await DB.batch(sql.split('--> statement-breakpoint').map(s => DB.prepare(s.trim())));
  }
  const sqlite = new SQLite(join(source, 'uknode.sqlite'));
  t.after(() => sqlite.close());
  sqlite.pragma('journal_mode=WAL');
  migrate(drizzle(sqlite), { migrationsFolder: 'migrations', migrationsTable: 'base_schema_migrations' });
  const path = 'assets/sunrise12345.png', previous = 'assets/moonset12345.png';
  const history = [{ path, name: '新.png', source: 'generated' }, { path: previous, name: '旧.png', source: 'upload' }];
  sqlite.exec(`
    INSERT INTO base_projects VALUES ('project12345','旧项目','ai-video',7);
    INSERT INTO base_nodes VALUES ('picture12345','project12345',10,11),('output123456','project12345',12,13);
    INSERT INTO base_edges VALUES ('edge12345678','picture12345','output123456',1,12,13);
    INSERT INTO view_node_groups VALUES ('group1234567','project12345','第一组');
    INSERT INTO view_group_nodes VALUES ('picture12345','group1234567');
    INSERT INTO view_node_layouts VALUES ('picture12345',3.5,-27);
    INSERT INTO ext_ai_video_nodes(node_id,kind,output_filename,steps,input_order) VALUES ('output123456','output','clip',15,'["picture12345"]');
    INSERT INTO base_batch_receipts VALUES ('project12345','batch1234567',7);
  `);
  sqlite.prepare('INSERT INTO ext_ai_video_nodes(node_id,kind,image_path,image_name,image_history,prompt,image_options) VALUES (?,?,?,?,?,?,?)')
    .run('picture12345','image',path,'新.png',JSON.stringify(history),'星光','{"quality":"high"}');
  await mkdir(join(source,'ai-canvas/assets'), { recursive: true });
  await mkdir(join(source,'ext/ai-video/assets'), { recursive: true });
  await writeFile(join(source,'ai-canvas',path),'new picture');
  await writeFile(join(source,'ai-canvas/assets','散落 #.txt'),'other file');
  const run = () => importBackup(source, platform.env);
  await assert.rejects(run(), /缺少当前或历史图片/);
  assert.equal((await MEDIA.list()).objects.length, 0);
  await writeFile(join(source,'ext/ai-video',previous),'old picture');
  // Simulate an interrupted copy with one matching object and one matching row.
  await MEDIA.put('ai-canvas/' + previous, 'old picture');
  await DB.prepare("INSERT INTO base_projects VALUES ('project12345','旧项目','ai-video',7)").run();
  const result = await run();
  assert.equal(result.files, 3);
  assert.equal(result.rows.ext_ai_video_image_files, 2);
  assert.deepEqual(await run(), result);
  const graph = await readGraph(DB, 'project12345');
  assert.equal(graph.revision, 7);
  assert.equal(graph.edges[0].source, 'picture12345');
  assert.equal(graph.layouts[0].x, 3.5);
  assert.equal(graph.groups.length, 1);
  assert.deepEqual(graph.attachments.find(a => a.nodeId === 'picture12345').data.history, history);
  assert.equal(await (await MEDIA.get('ai-canvas/' + previous)).text(),'old picture');
  assert.equal(await (await MEDIA.get('ai-canvas/assets/散落 #.txt')).text(),'other file');
  await MEDIA.put('ai-canvas/' + previous, 'different');
  await assert.rejects(run(), /R2 素材内容冲突/);
  await DB.prepare("UPDATE base_projects SET revision=8").run();
  await assert.rejects(run(), /D1 已有不同记录/);
  assert.equal(sqlite.prepare('SELECT count(*) FROM ext_ai_video_image_files').pluck().get(),0);
  assert.equal(sqlite.prepare('SELECT revision FROM base_projects').pluck().get(),7);
});
