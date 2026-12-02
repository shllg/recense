CREATE TABLE `viewed_topics` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`review_id` text NOT NULL,
	`slug` text NOT NULL,
	`revision_seq` integer NOT NULL,
	`digest` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`review_id`) REFERENCES `reviews`(`owner_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "viewed_topics_revision_seq_positive" CHECK("viewed_topics"."revision_seq" > 0)
);
--> statement-breakpoint
CREATE INDEX `viewed_topics_owner_idx` ON `viewed_topics` (`owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `viewed_topics_owner_id_unique` ON `viewed_topics` (`owner_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `viewed_topics_owner_review_slug_unique` ON `viewed_topics` (`owner_id`,`review_id`,`slug`);