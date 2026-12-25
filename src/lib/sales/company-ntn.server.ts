import { eq } from "drizzle-orm";
import { db } from "@/db";
import { SALES_SETTINGS_SINGLETON_ID, salesSettings } from "@/db/schemas/sales-schema";

/** The NTN to print on invoices, or null when none is set. */
export async function loadCompanyNtn(): Promise<string | null> {
  const [row] = await db
    .select({ companyNtn: salesSettings.companyNtn })
    .from(salesSettings)
    .where(eq(salesSettings.id, SALES_SETTINGS_SINGLETON_ID))
    .limit(1);
  return row?.companyNtn ?? null;
}
