CREATE TABLE `item_tags` (
	`owner_id` text NOT NULL,
	`item_id` text NOT NULL,
	`tag_id` text NOT NULL,
	`added_by` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`owner_id`, `item_id`, `tag_id`, `added_by`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`item_id`) REFERENCES `reviews`(`owner_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`tag_id`) REFERENCES `tags`(`owner_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "item_tags_added_by_check" CHECK("item_tags"."added_by" in ('reviewer', 'agent'))
);
--> statement-breakpoint
CREATE INDEX `item_tags_owner_idx` ON `item_tags` (`owner_id`);--> statement-breakpoint
CREATE INDEX `item_tags_owner_tag_idx` ON `item_tags` (`owner_id`,`tag_id`);--> statement-breakpoint
CREATE TABLE `tags` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`color_key` text,
	`created_by` text NOT NULL,
	`created_instance_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_instance_id`) REFERENCES `instances`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "tags_created_by_check" CHECK("tags"."created_by" in ('reviewer', 'agent'))
);
--> statement-breakpoint
CREATE INDEX `tags_owner_idx` ON `tags` (`owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `tags_owner_id_unique` ON `tags` (`owner_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `tags_owner_name_key_unique` ON `tags` (`owner_id`,`name_key`);