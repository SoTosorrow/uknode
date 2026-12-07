import type { BaseEdge, Project } from '../core/model.js';
import type { GraphData } from '../runtime/document.js';
import type { Change, ChangeBatch } from '../runtime/protocol.js';
import { changeKey } from '../runtime/protocol.js';
import { WriteError } from '../runtime/errors.js';

type Value = string | number | null;
export type Statement = { sql: string; params: Value[] };
const statement = (sql: string, ...params: Value[]): Statement => ({ sql, params });

// The guard runs as the first statement of the same D1 batch as the writes.
export function graphWrites(projectId: string, batch: ChangeBatch, business: string) {
  const nodes = new Set<string>(), edges = new Set<string>(), groups = new Set<string>();
  const seen = new Set<string>();
  const rows = new Map<Change['type'], unknown[]>();
  function add(type: Change['type'], row: unknown) {
    const list = rows.get(type);
    if (list) list.push(row); else rows.set(type, [row]);
  }
  for (const change of batch.changes) {
    const key = changeKey(change);
    if (seen.has(key)) throw new WriteError('DUPLICATE_CHANGE', '同一批次中每个对象只能出现一次');
    seen.add(key);
    switch (change.type) {
      case 'node.put': nodes.add(change.node.id); add(change.type, change.node.id); break;
      case 'node.delete': nodes.add(change.id); add(change.type, change.id); break;
      case 'edge.put':
        nodes.add(change.edge.source); nodes.add(change.edge.target); edges.add(change.edge.id);
        add(change.type, change.edge); break;
      case 'edge.delete': edges.add(change.id); add(change.type, change.id); break;
      case 'layout.put': nodes.add(change.layout.nodeId); add(change.type, change.layout); break;
      case 'layout.delete': nodes.add(change.layout.nodeId); add(change.type, change.layout.nodeId); break;
      case 'group.put': {
        const name = change.group.name.trim();
        if (!name || name.length > 100) throw new WriteError('INVALID_GROUP_NAME', '请输入 1–100 字的节点组名称');
        groups.add(change.group.id); add(change.type, { ...change.group, name }); break;
      }
      case 'group.delete': groups.add(change.id); add(change.type, change.id); break;
      case 'groupNode.set':
        nodes.add(change.nodeId);
        if (change.groupId) groups.add(change.groupId);
        add(change.type, change); break;
      case 'attachment.put':
      case 'attachment.delete': nodes.add(change.attachment.nodeId); break;
    }
  }
  const writes = [statement('INSERT INTO base_batch_guard(project_id, expected_revision, business, nodes, edges, groups_) VALUES (?, ?, ?, ?, ?, ?)',
    projectId, batch.expectedRevision, business, JSON.stringify([...nodes]), JSON.stringify([...edges]), JSON.stringify([...groups]))];
  // Chunk JSON parameters, not transactions. Large group moves still have one revision.
  function run(type: Change['type'], sql: string, ...params: Value[]) {
    const data = rows.get(type) ?? [];
    for (let start = 0; start < data.length; start += 500) {
      writes.push(statement(sql, JSON.stringify(data.slice(start, start + 500)), ...params));
    }
  }
  run('group.delete', 'DELETE FROM view_node_groups WHERE id IN (SELECT value FROM json_each(?1))');
  run('groupNode.set', "DELETE FROM view_group_nodes WHERE node_id IN (SELECT value ->> '$.nodeId' FROM json_each(?1) WHERE value ->> '$.groupId' IS NULL)");
  run('edge.delete', 'DELETE FROM base_edges WHERE id IN (SELECT value FROM json_each(?1))');
  run('layout.delete', 'DELETE FROM view_node_layouts WHERE node_id IN (SELECT value FROM json_each(?1))');
  run('node.delete', 'DELETE FROM base_nodes WHERE id IN (SELECT value FROM json_each(?1))');
  const now = Date.now();
  run('node.put', `INSERT INTO base_nodes(id, project_id, created_at, updated_at)
    SELECT value, ?2, ?3, ?3 FROM json_each(?1) WHERE true ON CONFLICT(id) DO NOTHING`, projectId, now);
  run('group.put', `INSERT INTO view_node_groups(id, project_id, name)
    SELECT value ->> '$.id', ?2, value ->> '$.name' FROM json_each(?1) WHERE true
    ON CONFLICT(id) DO UPDATE SET name=excluded.name`, projectId);
  run('groupNode.set', `INSERT INTO view_group_nodes(node_id, group_id)
    SELECT value ->> '$.nodeId', value ->> '$.groupId' FROM json_each(?1) WHERE value ->> '$.groupId' IS NOT NULL
    ON CONFLICT(node_id) DO UPDATE SET group_id=excluded.group_id`);
  run('layout.put', `INSERT INTO view_node_layouts(node_id,x,y)
    SELECT value ->> '$.nodeId', value ->> '$.x', value ->> '$.y' FROM json_each(?1) WHERE true
    ON CONFLICT(node_id) DO UPDATE SET x=excluded.x, y=excluded.y`);
  run('edge.put', `INSERT INTO base_edges(id,source_node_id,target_node_id,directed,created_at,updated_at)
    SELECT value ->> '$.id', value ->> '$.source', value ->> '$.target', value ->> '$.directed', ?2, ?2 FROM json_each(?1) WHERE true
    ON CONFLICT(id) DO UPDATE SET source_node_id=excluded.source_node_id, target_node_id=excluded.target_node_id,
    directed=excluded.directed, updated_at=excluded.updated_at`, now);
  const revision = batch.expectedRevision + 1;
  writes.push(statement('UPDATE base_projects SET revision=? WHERE id=?', revision, projectId),
    statement('INSERT INTO base_batch_receipts(project_id,batch_id,revision) VALUES (?,?,?)', projectId, batch.batchId, revision),
    statement('DELETE FROM base_batch_receipts WHERE project_id=? AND revision<=?', projectId, revision - 1000));
  return writes;
}

export const projectList = 'SELECT id, name, business FROM base_projects';
export const projectInsert = 'INSERT INTO base_projects(id,name,business) VALUES(?,?,?)';
export const receiptQuery = 'SELECT revision FROM base_batch_receipts WHERE project_id=? AND batch_id=?';
export const graphReads = [
  'SELECT id, name, business, revision FROM base_projects WHERE id=?',
  'SELECT id FROM base_nodes WHERE project_id=? ORDER BY created_at,id',
  `SELECT e.id, e.source_node_id AS source, e.target_node_id AS target, e.directed
   FROM base_edges e JOIN base_nodes n ON e.source_node_id=n.id WHERE n.project_id=? ORDER BY e.created_at,e.id`,
  `SELECT l.node_id AS nodeId, l.x, l.y FROM view_node_layouts l JOIN base_nodes n ON n.id=l.node_id WHERE n.project_id=? ORDER BY n.id`,
  'SELECT id,name FROM view_node_groups WHERE project_id=? ORDER BY name,id',
  `SELECT m.node_id AS nodeId,m.group_id AS groupId FROM view_group_nodes m JOIN view_node_groups g ON g.id=m.group_id
   WHERE g.project_id=? ORDER BY m.node_id`,
] as const;

export function graphWriteError(error: unknown) {
  const messages = [String(error), error instanceof Error ? String(error.cause) : ''].join(' ');
  if (messages.includes('REVISION_CONFLICT')) return new WriteError('REVISION_CONFLICT', '数据库已被其他页面修改，当前修改仍保留在本页');
  if (messages.includes('UNKNOWN_EXTENSION')) return new WriteError('UNKNOWN_EXTENSION', '项目业务类型不匹配');
  if (messages.includes('PROJECT_BOUNDARY')) return new WriteError('PROJECT_BOUNDARY', '只能修改本项目的节点、连线和节点组');
  if (messages.includes('PROJECT_NOT_FOUND')) return new WriteError('PROJECT_NOT_FOUND', '项目不存在');
  if (messages.includes('FOREIGN KEY constraint failed')) return new WriteError('MISSING_NODE', '关联的节点不存在或目标节点组不存在');
  return error;
}

export function graphSnapshot([projects, nodes, edges, layouts, groups, groupNodes]: unknown[][]): GraphData {
  const row = projects[0] as Project & { revision: number } | undefined;
  if (!row) throw new WriteError('PROJECT_NOT_FOUND', '项目不存在');
  const { revision, ...project } = row;
  return { project, revision, nodes: nodes as GraphData['nodes'],
    edges: (edges as Array<Omit<BaseEdge, 'directed'> & { directed: number }>).map(edge => ({ ...edge, directed: Boolean(edge.directed) })),
    layouts: layouts as GraphData['layouts'], groups: groups as GraphData['groups'],
    groupNodes: groupNodes as GraphData['groupNodes'], attachments: [] };
}
