import { readFileSync } from 'node:fs';
import SQLite from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { nanoid } from 'nanoid';
import { createSessionStore } from '../src/runtime/client/session.js';
import { createEditor } from '../src/view/editor-store.js';
import type { ChangeBatch } from '../src/runtime/protocol.js';
import type { Project } from '../src/core/model.js';
import { WriteError } from '../src/runtime/errors.js';
import type { StorageExtension } from '../src/storage/extensions.js';
import { graphReads, graphSnapshot, graphWrites, graphWriteError, projectList, projectInsert, receiptQuery } from '../src/storage/graph-sql.js';

export const createTestEditor = () => createEditor(createSessionStore());
export const testProject = { id: 'localProject', business: 'basic', name: 'Test' };

// The session and v0.11 migration tests use the same graph statements as D1.
// The synchronous harness also exercises the video extension during its migration.
export function openTestGraph(filename: string, extension?: StorageExtension) {
  const sqlite = new SQLite(filename), db = drizzle(sqlite);
  sqlite.pragma('foreign_keys = ON');
  migrate(db, { migrationsFolder: 'migrations', migrationsTable: 'base_schema_migrations' });
  if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name='base_batch_guard'").get()) {
    sqlite.exec(readFileSync('migrations-d1/0001_batch_guard.sql', 'utf8'));
  }
  function listProjects() { return sqlite.prepare<[], Project>(projectList + ' ORDER BY name,id').all(); }
  function createProject(name: string, business: string) {
    if (!name.trim() || name.trim().length > 100) throw new WriteError('INVALID_PROJECT_NAME', '请输入 1–100 字的项目名称');
    if (business !== 'basic' && business !== extension?.namespace) throw new WriteError('UNKNOWN_EXTENSION', '未知项目业务');
    const project = { id: nanoid(12), name: name.trim(), business };
    sqlite.prepare(projectInsert).run(project.id, project.name, business);
    return project;
  }
  function readGraph(id: string) {
    const graph = graphSnapshot(graphReads.map(sql => sqlite.prepare(sql).all(id)));
    if (extension?.namespace === graph.project.business) graph.attachments = extension.read(db, id);
    return graph;
  }
  const applyBatch = sqlite.transaction((id: string, batch: ChangeBatch) => {
    const receipt = sqlite.prepare<[string, string], { revision: number }>(receiptQuery).get(id, batch.batchId);
    if (receipt) return { batchId: batch.batchId, revision: receipt.revision };
    const project = listProjects().find(p => p.id === id);
    if (!project) throw new WriteError('PROJECT_NOT_FOUND', '项目不存在');
    try {
      for (const { sql, params } of graphWrites(id, batch, project.business)) {
        const query = sqlite.prepare(sql);
        if (sql.includes('?1')) query.run(Object.fromEntries(params.map((value, index) => [index + 1, value])));
        else query.run(...params);
      }
      for (const change of batch.changes) {
        if (change.type !== 'attachment.put' && change.type !== 'attachment.delete') continue;
        if (!extension || project.business !== extension.namespace || change.attachment.namespace !== extension.namespace) {
          throw new WriteError('UNKNOWN_EXTENSION', '业务数据与所选项目不符');
        }
        if (change.type === 'attachment.put') extension.put(db, change.attachment);
        else extension.delete(db, change.attachment.nodeId);
      }
    } catch (error) { throw graphWriteError(error); }
    return { batchId: batch.batchId, revision: batch.expectedRevision + 1 };
  });
  const close = () => sqlite.close();
  const project = listProjects()[0] ?? createProject('Test', extension?.namespace ?? 'basic');
  return { db, project, close, service: { listProjects, createProject, readGraph, applyBatch, close },
    readGraph: () => readGraph(project.id), applyBatch: (batch: ChangeBatch) => applyBatch(project.id, batch) };
}
