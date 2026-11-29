import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { and, eq, or, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { StorageExtension } from '../../storage/extensions.js';
import { WriteError } from '../../runtime/errors.js';
import { baseNodes, baseProjects } from '../../storage/schema.js';
import { chooseImage, namespace, parseVideoData, videoAttachment, type VideoData } from './model.js';
import { videoNodes } from './schema.js';

export function findImageReferences(db: BetterSQLite3Database, filename: string) {
  const path = 'assets/' + filename;
  return db.select({ usage: sql<'current' | 'history'>`case when ${videoNodes.imagePath} = ${path} then 'current' else 'history' end`,
    projectId: baseProjects.id, projectName: baseProjects.name, nodeId: videoNodes.nodeId })
    .from(videoNodes)
    .innerJoin(baseNodes, eq(baseNodes.id, videoNodes.nodeId))
    .innerJoin(baseProjects, eq(baseProjects.id, baseNodes.projectId))
    .where(and(eq(baseProjects.business, namespace), eq(videoNodes.kind, 'image'), or(eq(videoNodes.imagePath, path),
      sql`exists (select 1 from json_each(${videoNodes.imageHistory}) where value ->> '$.path' = ${path})`)))
    .orderBy(baseProjects.name, baseProjects.id, videoNodes.nodeId).all();
}

export function videoStorage(directory: string): StorageExtension {
  return {
    namespace,
    read(db, projectId) {
      return db.select().from(videoNodes).innerJoin(baseNodes, eq(baseNodes.id, videoNodes.nodeId))
        .where(eq(baseNodes.projectId, projectId)).orderBy(videoNodes.nodeId).all().map(({ ext_ai_video_nodes: row }) => {
        const data: VideoData = row.kind === 'image' ? { kind: row.kind, path: row.imagePath, name: row.imageName!, prompt: row.prompt ?? '', ...(row.imageOptions && { options: row.imageOptions }), history: row.imageHistory ?? [] }
          : row.kind === 'prompt' ? { kind: row.kind, text: row.prompt! }
            : { kind: row.kind, outputFilename: row.outputFilename!, steps: row.steps, inputOrder: row.inputOrder! };
        return videoAttachment(row.nodeId, data);
      });
    },
    put(db, attachment) {
      let data = parseVideoData(attachment.data);
      if (data.kind === 'image' && !data.history) {
        // Older clients only send the current path. Preserve earlier entries on their updates.
        const previous = db.select({ history: videoNodes.imageHistory }).from(videoNodes).where(eq(videoNodes.nodeId, attachment.nodeId)).get();
        data = { ...data, history: previous?.history ?? [] };
        if (data.path) data = chooseImage(data, { path: data.path, name: data.name, source: 'existing' });
      }
      if (data.kind === 'image' && data.path && !existsSync(resolve(directory, data.path))) {
        // An existing broken reference can still save its prompt while the user repairs it.
        const previous = db.select({ path: videoNodes.imagePath, history: videoNodes.imageHistory }).from(videoNodes).where(eq(videoNodes.nodeId, attachment.nodeId)).get();
        const path = data.path;
        if (previous?.path !== path && !previous?.history?.some(item => item.path === path)) throw new WriteError('MISSING_IMAGE', '图片文件不存在，请重新上传');
      }
      const row = {
        nodeId: attachment.nodeId, kind: data.kind,
        imageHistory: data.kind === 'image' ? data.history ?? null : null,
        imageOptions: data.kind === 'image' ? data.options ?? null : null,
        imagePath: data.kind === 'image' ? data.path : null, imageName: data.kind === 'image' ? data.name : null,
        prompt: data.kind === 'image' ? data.prompt : data.kind === 'prompt' ? data.text : null,
        outputFilename: data.kind === 'output' ? data.outputFilename : null,
        steps: data.kind === 'output' ? data.steps : null, inputOrder: data.kind === 'output' ? data.inputOrder : null,
      };
      db.insert(videoNodes).values(row).onConflictDoUpdate({ target: videoNodes.nodeId, set: row }).run();
    },
    delete(db, nodeId) { db.delete(videoNodes).where(eq(videoNodes.nodeId, nodeId)).run(); },
  };
}
