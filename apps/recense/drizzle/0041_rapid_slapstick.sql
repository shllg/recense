CREATE TABLE `blob_cleanups` (
	`owner_id` text NOT NULL,
	`sha256` text NOT NULL,
	PRIMARY KEY(`owner_id`, `sha256`),
	FOREIGN KEY (`owner_id`) REFERENCES `owners`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `blob_cleanups_owner_idx` ON `blob_cleanups` (`owner_id`);