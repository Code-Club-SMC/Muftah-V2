ALTER TABLE "film_rolls" DROP CONSTRAINT "film_rolls_status_check";--> statement-breakpoint
ALTER TABLE "film_rolls" DROP CONSTRAINT "film_rolls_returned_by_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "film_rolls" DROP COLUMN "returned_kg";--> statement-breakpoint
ALTER TABLE "film_rolls" DROP COLUMN "returned_by_id";--> statement-breakpoint
ALTER TABLE "film_rolls" DROP COLUMN "returned_at";--> statement-breakpoint
ALTER TABLE "film_rolls" ADD CONSTRAINT "film_rolls_status_check" CHECK ("film_rolls"."status" IN ('open', 'finished'));