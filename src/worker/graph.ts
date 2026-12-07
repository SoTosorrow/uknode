import { nanoid } from 'nanoid';
import type { Project } from '../core/model.js';
import type { GraphData } from '../runtime/document.js';
import type { ChangeBatch } from '../runtime/protocol.js';
import { WriteError } from '../runtime/errors.js';
import { graphReads, graphSnapshot, graphWrites, graphWriteError, projectInsert, projectList, receiptQuery } from '../storage/graph-sql.js';

export async function listProjects(db: D1Database) {
  return (await db.prepare(projectList + " WHERE business='basic' ORDER BY name,id").all<Project>()).results;
}

export async function createProject(db: D1Database, name: string) {
  const project: Project = { id: nanoid(12), name: name.trim(), business: 'basic' };
  if (!project.name || project.name.length > 100) throw new WriteError('INVALID_PROJECT_NAME', '请输入 1–100 字的项目名称');
  await db.prepare(projectInsert).bind(project.id, project.name, project.business).run();
  return project;
}

export async function readGraph(db: D1Database, id: string): Promise<GraphData> {
  const result = await db.batch(graphReads.map(sql => db.prepare(sql).bind(id)));
  const graph = graphSnapshot(result.map(query => query.results));
  if (graph.project.business !== 'basic') throw new WriteError('UNKNOWN_EXTENSION', '此版本仅开放普通画布');
  return graph;
}

export async function applyBatch(db: D1Database, id: string, batch: ChangeBatch) {
  const { batchId, expectedRevision } = batch;
  // A retry after a lost response must also work after another client has saved.
  const readReceipt = () => db.prepare(receiptQuery).bind(id, batchId).first<{ revision: number }>();
  const prior = await readReceipt();
  if (prior) return { batchId, revision: prior.revision };
  if (batch.changes.some(change => change.type.startsWith('attachment.'))) throw new WriteError('UNKNOWN_EXTENSION', '普通画布不含业务字段');
  try {
    const statements = graphWrites(id, batch, 'basic');
    await db.batch(statements.map(({ sql, params }) => db.prepare(sql).bind(...params)));
    return { batchId, revision: expectedRevision + 1 };
  } catch (cause) {
    const error = graphWriteError(cause);
    if (error instanceof WriteError && error.code === 'REVISION_CONFLICT') {
      const receipt = await readReceipt();
      if (receipt) return { batchId, revision: receipt.revision };
    }
    throw error;
  }
}
