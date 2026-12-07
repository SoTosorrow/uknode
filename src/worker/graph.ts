import { readVideoRows, decodeVideoRow, videoWrites } from '../ext/ai-video/server/storage.js';
import { assetKey } from '../ext/ai-video/server/assets.js';
import { namespace } from '../ext/ai-video/model.js';
import { nanoid } from 'nanoid';
import type { Project } from '../core/model.js';
import type { GraphData } from '../runtime/document.js';
import type { ChangeBatch } from '../runtime/protocol.js';
import { WriteError } from '../runtime/errors.js';
import { graphReads, graphSnapshot, graphWrites, graphWriteError, projectInsert, projectList, receiptQuery } from '../storage/graph-sql.js';

export async function listProjects(db: D1Database) {
  return (await db.prepare(projectList + " ORDER BY name,id").all<Project>()).results;
}

export async function createProject(db: D1Database, name: string, business = 'basic') {
  if (business !== 'basic' && business !== namespace) throw new WriteError('UNKNOWN_EXTENSION', '未知项目业务');
  const project: Project = { id: nanoid(12), name: name.trim(), business };
  if (!project.name || project.name.length > 100) throw new WriteError('INVALID_PROJECT_NAME', '请输入 1–100 字的项目名称');
  await db.prepare(projectInsert).bind(project.id, project.name, project.business).run();
  return project;
}

export async function readGraph(db: D1Database, id: string): Promise<GraphData> {
  const result = await db.batch([...graphReads, readVideoRows].map(sql => db.prepare(sql).bind(id)));
  const graph = graphSnapshot(result.map(query => query.results));
  if (graph.project.business === namespace) graph.attachments = result[graphReads.length].results.map(row => decodeVideoRow(row as Parameters<typeof decodeVideoRow>[0]));
  return graph;
}

export async function applyBatch(db: D1Database, id: string, batch: ChangeBatch, media?: R2Bucket) {
  const { batchId, expectedRevision } = batch;
  // A retry after a lost response must also work after another client has saved.
  const readReceipt = () => db.prepare(receiptQuery).bind(id, batchId).first<{ revision: number }>();
  const project = await db.prepare(`SELECT p.business, p.revision, r.revision AS receipt FROM base_projects p
    LEFT JOIN base_batch_receipts r ON r.project_id=p.id AND r.batch_id=? WHERE p.id=?`).bind(batchId, id).first<{ business: string; revision: number; receipt: number | null }>();
  if (!project) throw new WriteError('PROJECT_NOT_FOUND', '项目不存在');
  if (project.receipt !== null) return { batchId, revision: project.receipt };
  if (project.revision !== expectedRevision) {
    throw new WriteError('REVISION_CONFLICT', '数据库已被其他页面修改，当前修改仍保留在本页');
  }
  try {
    const statements = graphWrites(id, batch, project.business);
    if (project.business === namespace) {
      statements.push(...await videoWrites(db, id, batch.changes, async path => Boolean(await media?.head(assetKey(path)))));
    } else if (batch.changes.some(change => change.type.startsWith('attachment.'))) {
      throw new WriteError('UNKNOWN_EXTENSION', '普通画布不含业务字段');
    }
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
