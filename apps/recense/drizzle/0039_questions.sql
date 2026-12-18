CREATE TABLE `question_sets` (
	`owner_id` text NOT NULL,
	`review_id` text NOT NULL,
	`revision_id` text NOT NULL,
	`path` text NOT NULL,
	`source_blob` text NOT NULL,
	`rendered_blob` text,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`owner_id`, `revision_id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`review_id`,`revision_id`) REFERENCES `revisions`(`owner_id`,`review_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`source_blob`) REFERENCES `blobs`(`owner_id`,`sha256`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`rendered_blob`) REFERENCES `blobs`(`owner_id`,`sha256`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `question_sets_owner_review_idx` ON `question_sets` (`owner_id`,`review_id`);--> statement-breakpoint
CREATE INDEX `question_sets_owner_source_blob_idx` ON `question_sets` (`owner_id`,`source_blob`);--> statement-breakpoint
CREATE INDEX `question_sets_owner_rendered_blob_idx` ON `question_sets` (`owner_id`,`rendered_blob`);--> statement-breakpoint
CREATE TABLE `revision_questions` (
	`owner_id` text NOT NULL,
	`review_id` text NOT NULL,
	`revision_id` text NOT NULL,
	`question_id` text NOT NULL,
	`position` integer NOT NULL,
	`fingerprint` text NOT NULL,
	`prompt` text NOT NULL,
	`type` text NOT NULL,
	`options` text NOT NULL,
	PRIMARY KEY(`owner_id`, `revision_id`, `question_id`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`review_id`,`revision_id`) REFERENCES `revisions`(`owner_id`,`review_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "revision_questions_type_check" CHECK("revision_questions"."type" in ('yes-no', 'one', 'many', 'text'))
);
--> statement-breakpoint
CREATE INDEX `revision_questions_owner_review_position_idx` ON `revision_questions` (`owner_id`,`review_id`,`revision_id`,`position`);--> statement-breakpoint
ALTER TABLE `comments` ADD `answer` text;--> statement-breakpoint
ALTER TABLE `threads` ADD `question_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `threads_owner_review_question_unique` ON `threads` (`owner_id`,`review_id`,`question_id`) WHERE "threads"."question_id" is not null;