import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import SQLite from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { canvasDirectory } from '../src/ext/ai-video/assets.js';
import { registerVideoRoutes } from '../src/ext/ai-video/routes.js';
import { videoStorage } from '../src/ext/ai-video/storage.js';
import { createApp } from '../src/app/backend/routes.js';
import { openTestGraph } from './fixtures.js';

function migrationFolder(dir: string, count: number) {
  const folder = join(dir, 'migrations'); mkdirSync(join(folder, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8'));
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
  for (const entry of journal.entries) copyFileSync(`migrations/${entry.tag}.sql`, join(folder, `${entry.tag}.sql`));
  return folder;
}

test('project reset discards legacy data once and preserves new edits after reopening', t => {
  const dir = mkdtempSync(join(tmpdir(), 'uknode-description-migration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folder = migrationFolder(dir, 2);
  const file = join(dir, 'graph.sqlite'), a = 'anchorNode01', b = 'anchorNode02';
  const old = new SQLite(file); old.pragma('foreign_keys = ON');
  migrate(drizzle(old), { migrationsFolder: folder, migrationsTable: 'base_schema_migrations' });
  for (const id of [a, b]) old.prepare('INSERT INTO base_nodes VALUES (?, 10, 20)').run(id);
  const edges = [
    { id: 'regularEdge1', source: a, target: b, directed: false },
    { id: 'parallelEdge', source: a, target: b, directed: true },
    { id: 'selfLoopEdge', source: b, target: b, directed: true },
  ];
  for (const edge of edges) old.prepare('INSERT INTO base_edges VALUES (?, ?, ?, ?, ?, 30, 40)')
    .run(edge.id, edge.source, edge.target, Number(edge.directed), '旧说明');
  old.prepare('INSERT INTO base_memberships VALUES (?, ?, 50)').run(a, b);
  old.prepare('INSERT INTO view_node_layouts VALUES (NULL, ?, 1, 2)').run(a);
  old.prepare('INSERT INTO view_node_layouts VALUES (?, ?, 3, 4)').run(a, b);
  old.prepare('INSERT INTO base_store_state VALUES (1, 7)').run();
  old.prepare('INSERT INTO base_batch_receipts VALUES (?, ?, 7)').run('oldBatch0001', 'old-format-hash');
  old.close();

  const service = openTestGraph(file);
  try {
    const graph = service.readGraph();
    assert.equal(graph.revision, 0);
    assert.deepEqual(graph.nodes, []);
    assert.deepEqual(graph.edges, []);
    assert.deepEqual(graph.layouts, []);
    service.applyBatch({ batchId: 'newBatch0001', expectedRevision: 0, changes: [{ type: 'node.put', node: { id: a } }] });
  } finally { service.close(); }
  const raw = new SQLite(file);
  try {
    assert.equal(raw.prepare("SELECT name FROM sqlite_schema WHERE name='base_memberships'").get(), undefined);
    assert.deepEqual(raw.pragma('foreign_key_check'), []);
    assert.equal(raw.pragma('integrity_check', { simple: true }), 'ok');
  } finally { raw.close(); }
  const reopened = openTestGraph(file);
  try {
    assert.equal(reopened.readGraph().revision, 1);
    assert.deepEqual(reopened.readGraph().nodes, [{ id: a }]);
  } finally { reopened.close(); }
});

test('0.1 image paths survive the directory move, seed history and deduplicate across uploads and restarts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'uknode-image-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = join(dir, 'uknode.sqlite'), old = new SQLite(filename);
  const path = 'assets/original0001.png', orphan = 'assets/previous0001.png';
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
  const oldDir = join(dir, 'ext', 'ai-video');
  mkdirSync(join(oldDir, 'assets'), { recursive: true });
  writeFileSync(join(oldDir, path), bytes);
  writeFileSync(join(oldDir, orphan), Buffer.concat([bytes, bytes]));
  migrate(drizzle(old), { migrationsFolder: migrationFolder(dir, 8), migrationsTable: 'base_schema_migrations' });
  old.prepare('INSERT INTO base_projects VALUES (?,?,?,?)').run('firstProject', '镜头', 'ai-video', 0);
  old.prepare('INSERT INTO base_nodes VALUES (?,?,?,?)').run('existingNode', 'firstProject', 1, 1);
  old.prepare('INSERT INTO ext_ai_video_nodes(node_id, kind, image_path, image_name, prompt) VALUES (?,?,?,?,?)')
    .run('existingNode', 'image', path, 'ref.png', 'day');
  old.close();

  async function open() {
    const directory = canvasDirectory(dir);
    assert.equal(directory, join(dir, 'ai-canvas'));
    const graph = openTestGraph(filename, videoStorage(directory)), app = createApp(graph.service);
    registerVideoRoutes(app, directory, graph.db);
    const headers = { host: 'localhost', 'content-type': 'application/octet-stream' };
    const upload = async (name: string, payload: Buffer) => {
      const r = await app.inject({ method: 'POST', url: '/api/ext/ai-video/images?name=' + name, headers, payload });
      assert.equal(r.statusCode, 201);
      return r.json().path as string;
    };
    return { app, graph, upload, directory };
  }
  const first = await open();
  let freshPath: string;
  const different = Buffer.concat([bytes, Buffer.from([2])]);
  try {
    assert.deepEqual(first.graph.readGraph().attachments[0].data.history, [{ path, name: 'ref.png', source: 'existing' }]);
    assert.equal(await first.upload('renamed.png', bytes), path);
    const [a, b] = await Promise.all([first.upload('a.png', different), first.upload('b.png', different)]);
    assert.equal(a, b);
    assert.notEqual(a, path);
    freshPath = a;
    const listing = (await first.app.inject({ url: '/api/ext/ai-video/library', headers: { host: 'localhost' } })).json();
    assert.deepEqual(listing.files, [path, orphan, a].map(p => p.slice(7)).sort());
    assert.deepEqual(readFileSync(join(first.directory, orphan)), Buffer.concat([bytes, bytes]));
  } finally { await first.app.close(); }
  const second = await open();
  try { assert.equal(await second.upload('again.png', different), freshPath); }
  finally { await second.app.close(); }
});
