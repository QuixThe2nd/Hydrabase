CREATE TABLE `movies` (
	`address` text NOT NULL,
	`confidence` real NOT NULL,
	`external_urls` text NOT NULL,
	`fetched_at` integer NOT NULL,
	`genres` text NOT NULL,
	`id` text NOT NULL,
	`image_url` text NOT NULL,
	`name` text NOT NULL,
	`original_language` text NOT NULL,
	`original_name` text NOT NULL,
	`overview` text NOT NULL,
	`plugin_id` text NOT NULL,
	`popularity` real NOT NULL,
	`soul_id` text NOT NULL,
	`vote_average` real NOT NULL,
	`vote_count` integer NOT NULL,
	`release_date` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_plugin_movie` ON `movies` (`plugin_id`,`id`,`address`);--> statement-breakpoint
CREATE TABLE `shows` (
	`address` text NOT NULL,
	`confidence` real NOT NULL,
	`external_urls` text NOT NULL,
	`fetched_at` integer NOT NULL,
	`genres` text NOT NULL,
	`id` text NOT NULL,
	`image_url` text NOT NULL,
	`name` text NOT NULL,
	`original_language` text NOT NULL,
	`original_name` text NOT NULL,
	`overview` text NOT NULL,
	`plugin_id` text NOT NULL,
	`popularity` real NOT NULL,
	`soul_id` text NOT NULL,
	`vote_average` real NOT NULL,
	`vote_count` integer NOT NULL,
	`first_air_date` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_plugin_show` ON `shows` (`plugin_id`,`id`,`address`);