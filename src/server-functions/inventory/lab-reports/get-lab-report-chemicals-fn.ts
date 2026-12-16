import { createServerFn } from "@tanstack/react-start";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { chemicals } from "@/db/schemas/inventory-schema";
import { chemicalReportCoverage } from "@/lib/inventory/chemical-report-coverage.server";
import { requireLabReportReadMiddleware } from "@/lib/middlewares";

/** Chemicals that were bought or already have a report. No stock levels or prices. */
export const getLabReportChemicalsFn = createServerFn()
  .middleware([requireLabReportReadMiddleware])
  .handler(async () => {
    const rows = await db
      .select({ id: chemicals.id, name: chemicals.name })
      .from(chemicals)
      .orderBy(asc(chemicals.name), asc(chemicals.id));
    const coverage = await chemicalReportCoverage(rows.map((row) => row.id));
    return rows
      .map((row) => ({ ...row, ...coverage[row.id] }))
      .filter((row) => row.purchaseCount > 0 || row.reportCount > 0);
  });
