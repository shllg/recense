CREATE TABLE `item_view_preferences` (
	`owner_id` text NOT NULL,
	`view_key` text NOT NULL,
	`position` integer,
	`hidden` integer NOT NULL,
	PRIMARY KEY(`owner_id`, `view_key`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `item_view_preferences_owner_idx` ON `item_view_preferences` (`owner_id`);--> statement-breakpoint
CREATE TABLE `item_views` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`definition_version` integer NOT NULL,
	`definition` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `item_views_owner_idx` ON `item_views` (`owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `item_views_owner_id_unique` ON `item_views` (`owner_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `item_views_owner_name_key_unique` ON `item_views` (`owner_id`,`name_key`);