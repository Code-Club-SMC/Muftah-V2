CREATE TABLE "distributor_rate_group_members" (
	"group_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "distributor_rate_group_members_group_id_customer_id_pk" PRIMARY KEY("group_id","customer_id")
);
--> statement-breakpoint
ALTER TABLE "customers" DROP CONSTRAINT "customers_rate_group_id_distributor_rate_groups_id_fk";
--> statement-breakpoint
DROP INDEX "customers_rate_group_id_idx";--> statement-breakpoint
ALTER TABLE "distributor_rate_group_members" ADD CONSTRAINT "distributor_rate_group_members_group_id_distributor_rate_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."distributor_rate_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_rate_group_members" ADD CONSTRAINT "distributor_rate_group_members_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "distributor_rate_group_members_customer_idx" ON "distributor_rate_group_members" USING btree ("customer_id");--> statement-breakpoint
ALTER TABLE "customers" DROP COLUMN "rate_group_id";