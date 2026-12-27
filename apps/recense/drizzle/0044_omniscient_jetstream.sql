CREATE TABLE `picks` (
	`comment_id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`review_id` text NOT NULL,
	`question_id` text NOT NULL,
	`choices` text NOT NULL,
	`fingerprint` text NOT NULL,
	`send_id` text,
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`comment_id`) REFERENCES `comments`(`owner_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`review_id`,`send_id`) REFERENCES `sends`(`owner_id`,`review_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `picks_owner_review_idx` ON `picks` (`owner_id`,`review_id`);--> statement-breakpoint
CREATE INDEX `picks_owner_review_send_idx` ON `picks` (`owner_id`,`review_id`,`send_id`);