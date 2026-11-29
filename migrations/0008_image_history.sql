CREATE TABLE `ext_ai_video_image_files` (
	`path` text PRIMARY KEY NOT NULL,
	`digest` text NOT NULL,
	`modified_at` real NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ext_ai_video_image_digest_idx` ON `ext_ai_video_image_files` (`digest`);--> statement-breakpoint
ALTER TABLE `ext_ai_video_nodes` ADD `image_history` text;
--> statement-breakpoint
UPDATE ext_ai_video_nodes
SET image_history = json_array(json_object('path', image_path, 'name', coalesce(image_name, ''), 'source', 'existing'))
WHERE kind = 'image' AND image_path IS NOT NULL;
