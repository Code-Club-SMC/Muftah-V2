CREATE TABLE "mixing_output_corrections" (
	"id" text PRIMARY KEY NOT NULL,
	"mixing_run_id" text NOT NULL,
	"previous_quantity" numeric(12, 3) NOT NULL,
	"new_quantity" numeric(12, 3) NOT NULL,
	"reason" text NOT NULL,
	"actor_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mixing_output_corrections" ADD CONSTRAINT "mixing_output_corrections_mixing_run_id_mixing_runs_id_fk" FOREIGN KEY ("mixing_run_id") REFERENCES "public"."mixing_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mixing_output_corrections" ADD CONSTRAINT "mixing_output_corrections_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mixing_output_corrections_run_idx" ON "mixing_output_corrections" USING btree ("mixing_run_id","created_at");