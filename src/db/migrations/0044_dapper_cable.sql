CREATE TABLE "distributor_rate_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"updated_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "rate_group_id" text;--> statement-breakpoint
ALTER TABLE "distributor_rate_groups" ADD CONSTRAINT "distributor_rate_groups_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "distributor_rate_groups_name_unique" ON "distributor_rate_groups" USING btree (lower("name"));--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_rate_group_id_distributor_rate_groups_id_fk" FOREIGN KEY ("rate_group_id") REFERENCES "public"."distributor_rate_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customers_rate_group_id_idx" ON "customers" USING btree ("rate_group_id");