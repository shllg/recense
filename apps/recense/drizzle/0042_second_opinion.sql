CREATE TABLE `contributors` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`review_id` text NOT NULL,
	`grant_id` text,
	`token_id` text,
	`name` text NOT NULL,
	`label` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`review_id`) REFERENCES `reviews`(`owner_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`review_id`,`grant_id`) REFERENCES `grants`(`owner_id`,`review_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `contributors_owner_idx` ON `contributors` (`owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `contributors_owner_grant_token_label_unique` ON `contributors` (`owner_id`,`grant_id`,`token_id`,`label`) WHERE "contributors"."grant_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `contributors_owner_id_unique` ON `contributors` (`owner_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `contributors_owner_review_id_unique` ON `contributors` (`owner_id`,`review_id`,`id`);--> statement-breakpoint
CREATE TABLE `grants` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`review_id` text NOT NULL,
	`scopes` text NOT NULL,
	`code_hash` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`review_id`) REFERENCES `reviews`(`owner_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`created_by`) REFERENCES `tokens`(`owner_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `grants_owner_idx` ON `grants` (`owner_id`);--> statement-breakpoint
CREATE INDEX `grants_owner_review_idx` ON `grants` (`owner_id`,`review_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `grants_owner_id_unique` ON `grants` (`owner_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `grants_code_hash_unique` ON `grants` (`code_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `grants_owner_review_id_unique` ON `grants` (`owner_id`,`review_id`,`id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`review_id` text NOT NULL,
	`thread_id` text NOT NULL,
	`author` text NOT NULL,
	`contributor_id` text,
	`body` text NOT NULL,
	`answer` text,
	`outcome` text,
	`send_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`review_id`,`thread_id`) REFERENCES `threads`(`owner_id`,`review_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`review_id`,`send_id`) REFERENCES `sends`(`owner_id`,`review_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`review_id`,`contributor_id`) REFERENCES `contributors`(`owner_id`,`review_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "comments_author_check" CHECK("__new_comments"."author" in ('user', 'agent', 'contributor')),
	CONSTRAINT "comments_contributor_check" CHECK(("__new_comments"."author" = 'contributor') = ("__new_comments"."contributor_id" is not null)),
	CONSTRAINT "comments_outcome_check" CHECK("__new_comments"."outcome" in ('fixed', 'explained', 'held', 'declined'))
);
--> statement-breakpoint
INSERT INTO `__new_comments`("id", "owner_id", "review_id", "thread_id", "author", "body", "answer", "outcome", "send_id", "created_at", "updated_at") SELECT "id", "owner_id", "review_id", "thread_id", "author", "body", "answer", "outcome", "send_id", "created_at", "updated_at" FROM `comments`;--> statement-breakpoint
DROP TABLE `comments`;--> statement-breakpoint
ALTER TABLE `__new_comments` RENAME TO `comments`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `comments_owner_idx` ON `comments` (`owner_id`);--> statement-breakpoint
CREATE INDEX `comments_owner_review_thread_idx` ON `comments` (`owner_id`,`review_id`,`thread_id`);--> statement-breakpoint
CREATE INDEX `comments_owner_review_send_idx` ON `comments` (`owner_id`,`review_id`,`send_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `comments_owner_id_unique` ON `comments` (`owner_id`,`id`);