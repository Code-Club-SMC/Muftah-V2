ALTER TABLE "invoices" ADD COLUMN "pv_number" integer;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "m_bill_number" integer;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "m_bill_fiscal_year" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_customer_pv_number_unique" ON "invoices" USING btree ("customer_id","pv_number") WHERE "invoices"."pv_number" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_fiscal_year_m_bill_number_unique" ON "invoices" USING btree ("m_bill_fiscal_year","m_bill_number") WHERE "invoices"."m_bill_number" is not null;