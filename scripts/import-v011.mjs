import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import SQLite from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { getPlatformProxy, unstable_readConfig } from 'wrangler';
import { assetPattern } from '../src/ext/ai-video/model.ts';

const tables = ['base_projects', 'base_nodes', 'view_node_groups', 'base_edges', 'view_node_layouts',
  'view_group_nodes', 'ext_ai_video_nodes', 'ext_ai_video_image_files', 'base_batch_receipts'];
const prefix = 'ai-canvas/';
const types = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

async function digest(stream) {
  const hash = createHash('sha256');
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

async function sourceFiles(source) {
  const files = new Map();
  async function visit(directory, path) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const filename = join(directory, entry.name);
      const relative = path + '/' + entry.name;
      if (entry.isDirectory()) { await visit(filename, relative); continue; }
      if (!entry.isFile()) throw new Error('素材目录包含非普通文件：' + filename);
      const hash = await digest(createReadStream(filename));
      const previous = files.get(relative);
      if (previous && previous.hash !== hash) throw new Error('旧素材目录存在同名文件冲突：' + relative);
      files.set(relative, { filename, hash, modified: (await stat(filename)).mtimeMs });
    }
  }
  for (const folder of ['ai-canvas/assets', 'ext/ai-video/assets']) {
    const directory = join(source, folder);
    const info = await stat(directory).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (info) await visit(directory, 'assets');
  }
  return files;
}

async function checkBucket(bucket, files) {
  const present = new Set();
  let cursor;
  do {
    const page = await bucket.list({ prefix: prefix + 'assets/', cursor });
    for (const item of page.objects) {
      const path = item.key.slice(prefix.length);
      const source = files.get(path);
      if (!source) throw new Error('R2 已有源备份之外的素材：' + path);
      const storedHash = item.checksums?.sha256;
      const hash = storedHash ? Buffer.from(storedHash).toString('hex') : await digest((await bucket.get(item.key)).body);
      if (hash !== source.hash) throw new Error('R2 素材内容冲突：' + path);
      present.add(path);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return present;
}

function tablePlan(snapshot, table) {
  const info = snapshot.pragma('table_info(' + table + ')');
  const columns = info.map(column => column.name);
  const keys = info.filter(column => column.pk).sort((a,b) => a.pk-b.pk).map(column => column.name);
  const select = 'SELECT ' + columns.join(',') + ' FROM ' + table;
  return { table, columns, keys, select, count: snapshot.prepare('SELECT count(*) FROM ' + table).pluck().get(),
    byKey: snapshot.prepare(select + ' WHERE ' + keys.map(key => key + '=?').join(' AND ')),
    insert: 'INSERT INTO ' + table + '(' + columns.join(',') + ') VALUES (' + columns.map(() => '?').join(',') + ') ON CONFLICT DO NOTHING' };
}

async function checkRows(db, plans, final) {
  for (const { table, select, keys, byKey, columns, count } of plans) {
    const page = db.prepare(select + ' ORDER BY ' + keys.join(',') + ' LIMIT 200 OFFSET ?');
    let offset = 0;
    while (true) {
      const { results } = await page.bind(offset).all();
      for (const row of results) {
        const id = keys.map(key => row[key]);
        const original = byKey.get(...id);
        if (!original || columns.some(key => original[key] !== row[key])) throw new Error('D1 已有不同记录：' + table + ' ' + id.join('/'));
      }
      offset += results.length;
      if (results.length < 200) break;
    }
    if (final && offset !== count) throw new Error('D1 行数不一致：' + table);
  }
}

export async function importBackup(source, { DB, MEDIA }) {
  const work = await mkdtemp(join(tmpdir(), 'uknode-snapshot-'));
  let snapshot;
  try {
    const filename = join(work, 'snapshot.sqlite');
    const original = new SQLite(join(source, 'uknode.sqlite'), { readonly: true, fileMustExist: true });
    try { await original.backup(filename); } finally { original.close(); }
    snapshot = new SQLite(filename);
    if (snapshot.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('SQLite 源库完整性检查失败');
    const journal = JSON.parse(await readFile('migrations/meta/_journal.json', 'utf8')).entries;
    const version = snapshot.prepare('SELECT max(created_at) FROM base_schema_migrations').pluck().get();
    if (!journal.slice(5).some(entry => entry.when === version)) throw new Error('源库不是受支持的 v0.11 项目数据库');
    // Only upgrade the temporary copy; never replay the destructive pre-project migration.
    migrate(drizzle(snapshot), { migrationsFolder: 'migrations', migrationsTable: 'base_schema_migrations' });
    if (snapshot.pragma('foreign_key_check').length) throw new Error('SQLite 源库含有失效外键');
    const files = await sourceFiles(source);
    const references = snapshot.prepare("SELECT image_path AS path FROM ext_ai_video_nodes WHERE image_path IS NOT NULL UNION SELECT json_extract(j.value,'$.path') FROM ext_ai_video_nodes n, json_each(n.image_history) j").all();
    const missing = references.filter(row => !files.has(row.path));
    if (missing.length) throw new Error('备份缺少当前或历史图片：' + missing.map(row => row.path).join(', '));
    const indexFile = snapshot.prepare('INSERT INTO ext_ai_video_image_files VALUES (?,?,?) ON CONFLICT(path) DO UPDATE SET digest=excluded.digest, modified_at=excluded.modified_at WHERE digest<>excluded.digest');
    for (const [path, file] of files) if (assetPattern.test(path)) indexFile.run(path, file.hash, file.modified);
    const plans = tables.map(table => tablePlan(snapshot, table));
    await checkRows(DB, plans, false);
    const present = await checkBucket(MEDIA, files);
    for (const [path, file] of files) {
      if (present.has(path)) continue;
      await MEDIA.put(prefix + path, await readFile(file.filename), {
        onlyIf: { etagDoesNotMatch: '*' }, sha256: file.hash,
        httpMetadata: { contentType: types[extname(path)] ?? 'application/octet-stream' },
      });
    }
    if ((await checkBucket(MEDIA, files)).size !== files.size) throw new Error('R2 素材数量不一致');
    for (const { select, columns, insert } of plans) {
      const statement = DB.prepare(insert);
      let batch = [];
      for (const row of snapshot.prepare(select).iterate()) {
        batch.push(statement.bind(...columns.map(key => row[key])));
        if (batch.length === 40) { await DB.batch(batch); batch = []; }
      }
      if (batch.length) await DB.batch(batch);
    }
    await checkRows(DB, plans, true);
    return { rows: Object.fromEntries(plans.map(plan => [plan.table, plan.count])), files: files.size };
  } finally {
    snapshot?.close();
    await rm(work, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({ options: { source: { type: 'string' }, local: { type: 'boolean' }, remote: { type: 'boolean' }, 'persist-to': { type: 'string' } } });
  if (!values.source || Boolean(values.local) === Boolean(values.remote) || (values.remote && values['persist-to'])) {
    throw new Error('用法：npm run import:v011 -- --source <data目录> (--local [--persist-to <目录>] | --remote)');
  }
  const work = await mkdtemp(join(tmpdir(), 'uknode-import-'));
  let platform;
  try {
    let configPath = resolve('wrangler.jsonc');
    let persist = values['persist-to'] ? { path: resolve(values['persist-to'], 'v3') } : true;
    if (values.remote) {
      const config = unstable_readConfig({ config: configPath });
      const db = config.d1_databases.find(binding => binding.binding === 'DB');
      const media = config.r2_buckets.find(binding => binding.binding === 'MEDIA');
      if (!db?.database_id || !media?.bucket_name) throw new Error('请先配置正式 DB 的 database_id 和 MEDIA 的 bucket_name');
      configPath = join(work, 'wrangler.json');
      await writeFile(configPath, JSON.stringify({ name: config.name, compatibility_date: config.compatibility_date,
        account_id: config.account_id,
        d1_databases: [{ binding: 'DB', database_id: db.database_id, database_name: db.database_name, remote: true }],
        r2_buckets: [{ binding: 'MEDIA', bucket_name: media.bucket_name, jurisdiction: media.jurisdiction, remote: true }] }));
      persist = false;
    }
    platform = await getPlatformProxy({ configPath, persist, remoteBindings: Boolean(values.remote), envFiles: [] });
    const result = await importBackup(resolve(values.source), platform.env);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    try { await platform?.dispose(); } finally { await rm(work, { recursive: true, force: true }); }
  }
}

if (import.meta.main) main().catch(error => { console.error(error.message); process.exitCode = 1; });
