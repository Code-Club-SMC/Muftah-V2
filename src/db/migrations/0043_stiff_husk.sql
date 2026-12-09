CREATE TABLE "film_rolls" (
	"id" text PRIMARY KEY NOT NULL,
	"warehouse_id" text NOT NULL,
	"material_id" text NOT NULL,
	"lot_id" text NOT NULL,
	"weight_kg" numeric(12, 3) NOT NULL,
	"remaining_kg" numeric(12, 3) NOT NULL,
	"cost_per_kg" numeric(12, 4) NOT NULL,
	"total_cost" numeric(12, 2) NOT NULL,
	"cost_charged" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"opened_receipt_id" text NOT NULL,
	"finished_receipt_id" text,
	"opened_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp,
	CONSTRAINT "film_rolls_status_check" CHECK ("film_rolls"."status" IN ('open', 'finished')),
	CONSTRAINT "film_rolls_amounts_check" CHECK ("film_rolls"."remaining_kg" >= 0 AND "film_rolls"."remaining_kg" <= "film_rolls"."weight_kg" AND "film_rolls"."cost_charged" <= "film_rolls"."total_cost")
);
--> statement-breakpoint
ALTER TABLE "packing_film_rolls" ADD COLUMN "film_roll_id" text;--> statement-breakpoint
ALTER TABLE "film_rolls" ADD CONSTRAINT "film_rolls_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "film_rolls" ADD CONSTRAINT "film_rolls_material_id_packaging_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."packaging_materials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "film_rolls" ADD CONSTRAINT "film_rolls_lot_id_material_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."material_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "film_rolls" ADD CONSTRAINT "film_rolls_opened_receipt_id_batch_packing_receipts_id_fk" FOREIGN KEY ("opened_receipt_id") REFERENCES "public"."batch_packing_receipts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "film_rolls" ADD CONSTRAINT "film_rolls_finished_receipt_id_batch_packing_receipts_id_fk" FOREIGN KEY ("finished_receipt_id") REFERENCES "public"."batch_packing_receipts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "film_rolls_one_open_idx" ON "film_rolls" USING btree ("warehouse_id","material_id") WHERE "film_rolls"."status" = 'open';--> statement-breakpoint
ALTER TABLE "packing_film_rolls" ADD CONSTRAINT "packing_film_rolls_film_roll_id_film_rolls_id_fk" FOREIGN KEY ("film_roll_id") REFERENCES "public"."film_rolls"("id") ON DELETE no action ON UPDATE no action;