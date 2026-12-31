CREATE TABLE "distributor_ledger_adjustment_allocations" (
	"id" text PRIMARY KEY NOT NULL,
	"credit_adjustment_id" text NOT NULL,
	"debit_adjustment_id" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reversed_at" timestamp with time zone,
	CONSTRAINT "ledger_adjustment_alloc_amount_check" CHECK ("distributor_ledger_adjustment_allocations"."amount" > 0),
	CONSTRAINT "ledger_adjustment_alloc_status_check" CHECK ("distributor_ledger_adjustment_allocations"."status" in ('active', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "distributor_ledger_adjustment_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"adjustment_id" text NOT NULL,
	"action" text NOT NULL,
	"old_values" jsonb,
	"new_values" jsonb NOT NULL,
	"changed_by_id" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_adjustment_versions_action_check" CHECK ("distributor_ledger_adjustment_versions"."action" in ('recorded', 'edited', 'approved', 'rejected', 'deleted'))
);
--> statement-breakpoint
CREATE TABLE "distributor_ledger_adjustments" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"customer_id" text NOT NULL,
	"direction" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"adjustment_date" date NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"open_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"credit_lot_id" text,
	"recorded_by_id" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_edited_by_id" text,
	"last_edited_at" timestamp with time zone,
	"reviewed_by_id" text,
	"reviewed_at" timestamp with time zone,
	"rejection_reason" text,
	"deleted_by_id" text,
	"deleted_at" timestamp with time zone,
	"delete_reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "distributor_ledger_adjustments_direction_check" CHECK ("distributor_ledger_adjustments"."direction" in ('debit', 'credit')),
	CONSTRAINT "distributor_ledger_adjustments_status_check" CHECK ("distributor_ledger_adjustments"."status" in ('waiting', 'approved', 'rejected', 'deleted')),
	CONSTRAINT "distributor_ledger_adjustments_amount_check" CHECK ("distributor_ledger_adjustments"."amount" > 0 and "distributor_ledger_adjustments"."open_amount" >= 0 and "distributor_ledger_adjustments"."open_amount" <= "distributor_ledger_adjustments"."amount"),
	CONSTRAINT "distributor_ledger_adjustments_open_amount_check" CHECK (("distributor_ledger_adjustments"."direction" = 'debit' and "distributor_ledger_adjustments"."status" = 'approved') or "distributor_ledger_adjustments"."open_amount" = 0),
	CONSTRAINT "distributor_ledger_adjustments_reason_check" CHECK (length(btrim("distributor_ledger_adjustments"."reason")) between 1 and 500),
	CONSTRAINT "distributor_ledger_adjustments_review_check" CHECK ((
        ("distributor_ledger_adjustments"."status" = 'waiting' and "distributor_ledger_adjustments"."reviewed_by_id" is null and "distributor_ledger_adjustments"."rejection_reason" is null) or
        ("distributor_ledger_adjustments"."status" = 'approved' and "distributor_ledger_adjustments"."reviewed_by_id" is not null and "distributor_ledger_adjustments"."reviewed_at" is not null) or
        ("distributor_ledger_adjustments"."status" = 'rejected' and "distributor_ledger_adjustments"."reviewed_by_id" is not null and nullif(btrim("distributor_ledger_adjustments"."rejection_reason"), '') is not null) or
        ("distributor_ledger_adjustments"."status" = 'deleted' and "distributor_ledger_adjustments"."deleted_by_id" is not null and "distributor_ledger_adjustments"."deleted_at" is not null and nullif(btrim("distributor_ledger_adjustments"."delete_reason"), '') is not null)
      ))
);
--> statement-breakpoint
ALTER TABLE "customer_credit_lots" DROP CONSTRAINT "customer_credit_lots_source_type_check";--> statement-breakpoint
ALTER TABLE "customer_credit_lots" ALTER COLUMN "source_invoice_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "account_number" integer;--> statement-breakpoint
ALTER TABLE "distributor_ledger_adjustment_allocations" ADD CONSTRAINT "distributor_ledger_adjustment_allocations_credit_adjustment_id_distributor_ledger_adjustments_id_fk" FOREIGN KEY ("credit_adjustment_id") REFERENCES "public"."distributor_ledger_adjustments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_ledger_adjustment_allocations" ADD CONSTRAINT "distributor_ledger_adjustment_allocations_debit_adjustment_id_distributor_ledger_adjustments_id_fk" FOREIGN KEY ("debit_adjustment_id") REFERENCES "public"."distributor_ledger_adjustments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_ledger_adjustment_versions" ADD CONSTRAINT "distributor_ledger_adjustment_versions_adjustment_id_distributor_ledger_adjustments_id_fk" FOREIGN KEY ("adjustment_id") REFERENCES "public"."distributor_ledger_adjustments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_ledger_adjustment_versions" ADD CONSTRAINT "distributor_ledger_adjustment_versions_changed_by_id_user_id_fk" FOREIGN KEY ("changed_by_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_ledger_adjustments" ADD CONSTRAINT "distributor_ledger_adjustments_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_ledger_adjustments" ADD CONSTRAINT "distributor_ledger_adjustments_credit_lot_id_customer_credit_lots_id_fk" FOREIGN KEY ("credit_lot_id") REFERENCES "public"."customer_credit_lots"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_ledger_adjustments" ADD CONSTRAINT "distributor_ledger_adjustments_recorded_by_id_user_id_fk" FOREIGN KEY ("recorded_by_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_ledger_adjustments" ADD CONSTRAINT "distributor_ledger_adjustments_last_edited_by_id_user_id_fk" FOREIGN KEY ("last_edited_by_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_ledger_adjustments" ADD CONSTRAINT "distributor_ledger_adjustments_reviewed_by_id_user_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_ledger_adjustments" ADD CONSTRAINT "distributor_ledger_adjustments_deleted_by_id_user_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_ledger_adjustment_alloc_credit" ON "distributor_ledger_adjustment_allocations" USING btree ("credit_adjustment_id");--> statement-breakpoint
CREATE INDEX "idx_ledger_adjustment_alloc_debit" ON "distributor_ledger_adjustment_allocations" USING btree ("debit_adjustment_id");--> statement-breakpoint
CREATE INDEX "idx_ledger_adjustment_versions_adjustment" ON "distributor_ledger_adjustment_versions" USING btree ("adjustment_id","changed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "distributor_ledger_adjustments_number_unique" ON "distributor_ledger_adjustments" USING btree ("number");--> statement-breakpoint
CREATE INDEX "idx_distributor_ledger_adjustments_customer_date" ON "distributor_ledger_adjustments" USING btree ("customer_id","adjustment_date");--> statement-breakpoint
CREATE INDEX "idx_distributor_ledger_adjustments_status" ON "distributor_ledger_adjustments" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "customers_account_number_unique" ON "customers" USING btree ("account_number");--> statement-breakpoint
ALTER TABLE "customer_credit_lots" ADD CONSTRAINT "customer_credit_lots_source_invoice_check" CHECK ("customer_credit_lots"."source_type" = 'ledger_adjustment' or "customer_credit_lots"."source_invoice_id" is not null);--> statement-breakpoint
ALTER TABLE "customer_credit_lots" ADD CONSTRAINT "customer_credit_lots_source_type_check" CHECK ("customer_credit_lots"."source_type" in ('sales_return', 'payment_overage', 'ledger_adjustment'));