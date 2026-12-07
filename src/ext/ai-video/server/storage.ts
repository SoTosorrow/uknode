import { chooseImage, namespace, parseVideoData, videoAttachment, type ImageVersion, type VideoData } from '../model.js';
import type { Change } from '../../../runtime/protocol.js';
import type { Statement } from '../../../storage/graph-sql.js';
import { WriteError } from '../../../runtime/errors.js';

type VideoRow = {
  node_id: string; kind: VideoData['kind']; image_path: string | null; image_name: string;
  image_options: string | null; image_history: string | null; prompt: string | null;
  output_filename: string; steps: number | null; input_order: string;
};

export const readVideoRows = `SELECT v.* FROM ext_ai_video_nodes v JOIN base_nodes n ON n.id=v.node_id
  WHERE n.project_id=? ORDER BY v.node_id`;
export function decodeVideoRow(row: VideoRow) {
  let data: VideoData;
  if (row.kind === 'image') data = { kind: row.kind, path: row.image_path, name: row.image_name, prompt: row.prompt ?? '',
    history: JSON.parse(row.image_history ?? '[]'), ...(row.image_options && { options: JSON.parse(row.image_options) }) };
  else if (row.kind === 'prompt') data = { kind: row.kind, text: row.prompt ?? '' };
  else data = { kind: row.kind, outputFilename: row.output_filename, steps: row.steps, inputOrder: JSON.parse(row.input_order) };
  return videoAttachment(row.node_id, data);
}

const upsert = `INSERT INTO ext_ai_video_nodes(node_id,kind,image_path,image_name,prompt,image_options,image_history,output_filename,steps,input_order)
  VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(node_id) DO UPDATE SET kind=excluded.kind,image_path=excluded.image_path,
  image_name=excluded.image_name,prompt=excluded.prompt,image_options=excluded.image_options,image_history=excluded.image_history,
  output_filename=excluded.output_filename,steps=excluded.steps,input_order=excluded.input_order`;

export async function videoWrites(db: D1Database, projectId: string, changes: Change[], hasImage: (path: string) => Promise<boolean>) {
  const writes: Statement[] = [];
  const edits = changes.filter(c => c.type === 'attachment.put' || c.type === 'attachment.delete');
  const images = edits.filter(c => c.type === 'attachment.put' && c.attachment.data.kind === 'image');
  const previous = new Map<string, VideoRow>();
  if (images.length) {
    const query = `SELECT v.* FROM ext_ai_video_nodes v JOIN base_nodes n ON n.id=v.node_id WHERE n.project_id=?
      AND v.kind='image' AND v.node_id IN (SELECT value FROM json_each(?))`;
    const rows = await db.prepare(query).bind(projectId, JSON.stringify(images.map(c => c.attachment.nodeId))).all<VideoRow>();
    for (const row of rows.results) previous.set(row.node_id, row);
  }
  const checked = new Set<string>();
  for (const edit of edits) {
    const { nodeId } = edit.attachment;
    if (edit.attachment.namespace !== namespace) throw new WriteError('UNKNOWN_EXTENSION', '业务数据与项目不符');
    if (edit.type === 'attachment.delete') {
      writes.push({ sql: 'DELETE FROM ext_ai_video_nodes WHERE node_id=?', params: [nodeId] });
      continue;
    }
    let data = parseVideoData(edit.attachment.data);
    if (data.kind === 'image') {
      const old = previous.get(nodeId);
      const history: ImageVersion[] = JSON.parse(old?.image_history ?? '[]');
      if (!data.history) {
        data = { ...data, history };
        if (data.path) data = chooseImage(data, { path: data.path, name: data.name, source: 'existing' });
      }
      const path = data.path;
      if (path && path !== old?.image_path && !history.some(v => v.path === path) && !checked.has(path)) {
        if (!await hasImage(path)) throw new WriteError('MISSING_IMAGE', '图片文件不存在，请重新上传');
        checked.add(path);
      }
    }
    const image = data.kind === 'image' ? data : null;
    const output = data.kind === 'output' ? data : null;
    writes.push({ sql: upsert, params: [nodeId, data.kind, image?.path ?? null, image?.name ?? null,
      data.kind === 'prompt' ? data.text : image?.prompt ?? null, image?.options ? JSON.stringify(image.options) : null,
      image ? JSON.stringify(image.history) : null, output?.outputFilename ?? null, output?.steps ?? null,
      output ? JSON.stringify(output.inputOrder) : null] });
  }
  return writes;
}

export async function imageReferences(db: D1Database, filename: string) {
  const result = await db.prepare(`SELECT p.id AS projectId,p.name AS projectName,v.node_id AS nodeId,
    CASE WHEN v.image_path=?1 THEN 'current' ELSE 'history' END AS usage
    FROM ext_ai_video_nodes v JOIN base_nodes n ON v.node_id=n.id JOIN base_projects p ON p.id=n.project_id
    WHERE p.business='ai-video' AND v.kind='image' AND (v.image_path=?1 OR EXISTS
    (SELECT 1 FROM json_each(v.image_history) WHERE value ->> '$.path'=?1)) ORDER BY p.name,p.id,v.node_id`).bind('assets/' + filename).all();
  return result.results;
}
