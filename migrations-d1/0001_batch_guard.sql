-- This view stores nothing. Its trigger checks the batch against the state at
-- the start of the write transaction and aborts before any rows are changed.
CREATE VIEW base_batch_guard AS SELECT NULL AS project_id, NULL AS expected_revision, NULL AS business,
  NULL AS nodes, NULL AS edges, NULL AS groups_ WHERE 0;
--> statement-breakpoint
CREATE TRIGGER validate_base_batch INSTEAD OF INSERT ON base_batch_guard BEGIN
  SELECT RAISE(ABORT,'PROJECT_NOT_FOUND') WHERE NOT EXISTS (SELECT 1 FROM base_projects WHERE id=NEW.project_id);
  SELECT RAISE(ABORT,'UNKNOWN_EXTENSION') WHERE (SELECT business FROM base_projects WHERE id=NEW.project_id) <> NEW.business;
  SELECT RAISE(ABORT,'REVISION_CONFLICT') WHERE (SELECT revision FROM base_projects WHERE id=NEW.project_id) <> NEW.expected_revision;
  SELECT RAISE(ABORT,'PROJECT_BOUNDARY') WHERE EXISTS (
    SELECT 1 FROM base_nodes WHERE id IN (SELECT value FROM json_each(NEW.nodes)) AND project_id<>NEW.project_id
  ) OR EXISTS (
    SELECT 1 FROM base_edges e JOIN base_nodes n ON n.id=e.source_node_id
    WHERE e.id IN (SELECT value FROM json_each(NEW.edges)) AND n.project_id<>NEW.project_id
  ) OR EXISTS (
    SELECT 1 FROM view_node_groups WHERE id IN (SELECT value FROM json_each(NEW.groups_)) AND project_id<>NEW.project_id
  );
END;
