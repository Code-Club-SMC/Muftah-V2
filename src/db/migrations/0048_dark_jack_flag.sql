CREATE TABLE "distributor_discount_group_members" (
	"group_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "distributor_discount_group_members_group_id_customer_id_pk" PRIMARY KEY("group_id","customer_id")
);
--> statement-breakpoint
CREATE TABLE "distributor_discount_group_rules" (
	"group_id" text NOT NULL,
	"recipe_id" text NOT NULL,
	"quantity_threshold" integer NOT NULL,
	"free_units" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "distributor_discount_group_rules_pk" PRIMARY KEY("group_id","recipe_id","quantity_threshold")
);
--> statement-breakpoint
CREATE TABLE "distributor_discount_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"updated_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "distributor_discount_group_members" ADD CONSTRAINT "distributor_discount_group_members_group_id_distributor_discount_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."distributor_discount_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_discount_group_members" ADD CONSTRAINT "distributor_discount_group_members_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_discount_group_rules" ADD CONSTRAINT "distributor_discount_group_rules_group_id_distributor_discount_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."distributor_discount_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_discount_group_rules" ADD CONSTRAINT "distributor_discount_group_rules_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_discount_groups" ADD CONSTRAINT "distributor_discount_groups_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "distributor_discount_group_members_customer_idx" ON "distributor_discount_group_members" USING btree ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "distributor_discount_groups_name_unique" ON "distributor_discount_groups" USING btree (lower("name"));