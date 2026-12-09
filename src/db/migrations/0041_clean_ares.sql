CREATE TABLE "batch_leftover_moves" (
	"id" text PRIMARY KEY NOT NULL,
	"from_mixing_run_id" text NOT NULL,
	"to_mixing_run_id" text NOT NULL,
	"quantity" numeric(12, 3) NOT NULL,
	"chemical_cost" numeric(12, 2) NOT NULL,
	"receiver_used_at_move" numeric(12, 3) NOT NULL,
	"reason" text NOT NULL,
	"actor_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"undone_at" timestamp,
	"undone_by_id" text
);
--> statement-breakpoint
ALTER TABLE "batch_leftover_moves" ADD CONSTRAINT "batch_leftover_moves_from_mixing_run_id_mixing_runs_id_fk" FOREIGN KEY ("from_mixing_run_id") REFERENCES "public"."mixing_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch_leftover_moves" ADD CONSTRAINT "batch_leftover_moves_to_mixing_run_id_mixing_runs_id_fk" FOREIGN KEY ("to_mixing_run_id") REFERENCES "public"."mixing_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch_leftover_moves" ADD CONSTRAINT "batch_leftover_moves_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch_leftover_moves" ADD CONSTRAINT "batch_leftover_moves_undone_by_id_user_id_fk" FOREIGN KEY ("undone_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "batch_leftover_moves_from_idx" ON "batch_leftover_moves" USING btree ("from_mixing_run_id","created_at");--> statement-breakpoint
CREATE INDEX "batch_leftover_moves_to_idx" ON "batch_leftover_moves" USING btree ("to_mixing_run_id","created_at");