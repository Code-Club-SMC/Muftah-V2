ALTER TABLE "film_rolls" DROP CONSTRAINT "film_rolls_status_check";--> statement-breakpoint
ALTER TABLE "film_rolls" ADD COLUMN "returned_kg" numeric(12, 3);--> statement-breakpoint
ALTER TABLE "film_rolls" ADD COLUMN "returned_by_id" text;--> statement-breakpoint
ALTER TABLE "film_rolls" ADD COLUMN "returned_at" timestamp;--> statement-breakpoint
ALTER TABLE "film_rolls" ADD CONSTRAINT "film_rolls_returned_by_id_user_id_fk" FOREIGN KEY ("returned_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "film_rolls" ADD CONSTRAINT "film_rolls_status_check" CHECK ("film_rolls"."status" IN ('open', 'finished', 'returned'));