CREATE TABLE "incoming_receipts" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"wallet_id" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"description" text NOT NULL,
	"reference_id" text NOT NULL,
	"recorded_by_id" text NOT NULL,
	"reviewed_by_id" text,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"transaction_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "incoming_receipts_amount_positive" CHECK ("incoming_receipts"."amount" > 0),
	CONSTRAINT "incoming_receipts_kind_check" CHECK ("incoming_receipts"."kind" in ('by_product_sale', 'supplier_return_refund', 'purchase_delete_refund')),
	CONSTRAINT "incoming_receipts_status_check" CHECK ("incoming_receipts"."status" in ('pending', 'approved', 'rejected', 'cancelled')),
	CONSTRAINT "incoming_receipts_approved_transaction_check" CHECK (("incoming_receipts"."status" = 'approved') = ("incoming_receipts"."transaction_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_method_status_check";--> statement-breakpoint
ALTER TABLE "other_income" ALTER COLUMN "transaction_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "expense_employee_id" text;--> statement-breakpoint
ALTER TABLE "incoming_receipts" ADD CONSTRAINT "incoming_receipts_wallet_id_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_receipts" ADD CONSTRAINT "incoming_receipts_recorded_by_id_user_id_fk" FOREIGN KEY ("recorded_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_receipts" ADD CONSTRAINT "incoming_receipts_reviewed_by_id_user_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_receipts" ADD CONSTRAINT "incoming_receipts_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incoming_receipts_status_idx" ON "incoming_receipts" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "incoming_receipts_reference_idx" ON "incoming_receipts" USING btree ("kind","reference_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_expense_employee_id_employees_id_fk" FOREIGN KEY ("expense_employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_method_status_check" CHECK ((
        ("payments"."method" in ('cash', 'expense_offset', 'customer_credit', 'bank_transfer') and "payments"."status" in ('pending', 'confirmed', 'cancelled', 'reversed')) or
        ("payments"."method" = 'cheque' and "payments"."status" in ('pending', 'confirmed', 'returned', 'cancelled', 'reversed'))
      ));