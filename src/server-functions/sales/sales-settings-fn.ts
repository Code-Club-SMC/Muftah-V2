import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { SALES_SETTINGS_SINGLETON_ID, salesSettings } from "@/db/schemas/sales-schema";
import {
  requireSalesConfigManageMiddleware,
  requireSalesConfigViewMiddleware,
} from "@/lib/middlewares";
import { companyNtnSchema } from "@/lib/sales/company-ntn";
import { loadCompanyNtn } from "@/lib/sales/company-ntn.server";

export const getSalesSettingsFn = createServerFn()
  .middleware([requireSalesConfigViewMiddleware])
  .handler(async () => ({ companyNtn: await loadCompanyNtn() }));

export const updateSalesSettingsFn = createServerFn({ method: "POST" })
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator(z.object({ companyNtn: companyNtnSchema }))
  .handler(async ({ data, context }) => {
    const { db } = await import("@/db");
    const values = {
      companyNtn: data.companyNtn || null,
      updatedById: context.session.user.id,
    };
    await db
      .insert(salesSettings)
      .values({ id: SALES_SETTINGS_SINGLETON_ID, ...values })
      .onConflictDoUpdate({
        target: salesSettings.id,
        set: { ...values, updatedAt: new Date() },
      });
    return { companyNtn: values.companyNtn };
  });
