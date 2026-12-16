import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { chemicalLabReports } from "@/db/schemas/inventory-schema";
import { requireLabReportReadMiddleware } from "@/lib/middlewares";
import { eq, desc, and } from "drizzle-orm";
import { z } from "zod";
import { purchaseRecords } from "@/db/schemas/supplier-schema";

// Lab staff may not see what a purchase cost, so prices and payments are left out.
const reportPurchase = {
    columns: { id: true, quantity: true, purchaseDate: true, voidedAt: true },
    with: { supplier: { columns: { supplierName: true } } },
} as const;

const getLabReportsSchema = z.object({
    chemicalId: z.string().min(1),
    purchaseId: z.string().min(1).optional(),
});

export const getLabReportsFn = createServerFn()
    .middleware([requireLabReportReadMiddleware])
    .inputValidator(getLabReportsSchema)
    .handler(async ({ data }) => {
        if (data.purchaseId) {
            const purchase = await db.query.purchaseRecords.findFirst({ where: eq(purchaseRecords.id, data.purchaseId) });
            if (!purchase || purchase.materialType !== "chemical" || purchase.chemicalId !== data.chemicalId) {
                throw new Error("Purchase does not belong to this chemical");
            }
        }
        const reports = await db.query.chemicalLabReports.findMany({
            where: and(eq(chemicalLabReports.chemicalId, data.chemicalId), data.purchaseId ? eq(chemicalLabReports.purchaseId, data.purchaseId) : undefined),
            with: {
                purchase: reportPurchase,
                createdBy: {
                    columns: { id: true, name: true },
                },
                chemical: {
                    columns: { id: true, name: true, unit: true },
                },
            },
            orderBy: [desc(chemicalLabReports.reportDate), desc(chemicalLabReports.id)],
        });

        return reports;
    });

const getLabReportByIdSchema = z.object({
    reportId: z.string().min(1),
});

export const getLabReportByIdFn = createServerFn()
    .middleware([requireLabReportReadMiddleware])
    .inputValidator(getLabReportByIdSchema)
    .handler(async ({ data }) => {
        const report = await db.query.chemicalLabReports.findFirst({
            where: eq(chemicalLabReports.id, data.reportId),
            with: {
                purchase: reportPurchase,
                createdBy: {
                    columns: { id: true, name: true },
                },
                chemical: {
                    columns: { id: true, name: true, unit: true },
                },
            },
        });

        if (!report) throw new Error("Lab report not found");
        return report;
    });
