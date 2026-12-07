CREATE TABLE "packing_film_rolls" (
	"id" text PRIMARY KEY NOT NULL,
	"receipt_id" text NOT NULL,
	"material_id" text NOT NULL,
	"position" integer NOT NULL,
	"weight_kg" numeric(12, 3) NOT NULL,
	"packs" integer NOT NULL,
	"film_used_kg" numeric(12, 3) NOT NULL,
	"finished" boolean NOT NULL,
	"loss_kg" numeric(12, 3) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "packing_material_use" ADD COLUMN "taken_quantity" numeric(12, 3);--> statement-breakpoint
ALTER TABLE "packing_film_rolls" ADD CONSTRAINT "packing_film_rolls_receipt_id_batch_packing_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."batch_packing_receipts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packing_film_rolls" ADD CONSTRAINT "packing_film_rolls_material_id_packaging_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."packaging_materials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "packing_film_rolls_receipt_roll_idx" ON "packing_film_rolls" USING btree ("receipt_id","material_id","position");