import { describe, expect, it } from "vitest";
import {
    getEditingInvoiceStockCredit,
    getInvoiceStockAvailability,
    type StockItem,
} from "@/components/sales/create-invoice-form/utils";

const cartonStock: StockItem = {
    id: "s1",
    recipeId: "r1",
    recipe: { name: "Detergent", containersPerCarton: 72, cartonPackagingId: "pkg" },
    quantityCartons: 0,
    quantityContainers: 0,
};

describe("getEditingInvoiceStockCredit", () => {
    it("credits back the units and full cartons an invoice already took, free cartons included", () => {
        const credit = getEditingInvoiceStockCredit(
            [{ recipeId: "r1", numberOfCartons: 60, freeCartons: 5, discountCartons: 0, dispatchedUnits: 65 * 72 }],
            [cartonStock],
        );
        expect(credit.get("r1")).toEqual({ units: 65 * 72, cartons: 65 });
    });

    it("falls back to saved cartons and loose packs when dispatched units were not stored", () => {
        const credit = getEditingInvoiceStockCredit(
            [{ recipeId: "r1", numberOfCartons: 2, discountCartons: 1, quantity: 4 }],
            [cartonStock],
        );
        expect(credit.get("r1")).toEqual({ units: 3 * 72 + 4, cartons: 3 });
    });

    it("makes a fully used product available again for the same quantity", () => {
        const credit = getEditingInvoiceStockCredit(
            [{ recipeId: "r1", numberOfCartons: 12, freeCartons: 1, dispatchedUnits: 13 * 72 }],
            [cartonStock],
        ).get("r1")!;
        const availability = getInvoiceStockAvailability(
            { ...cartonStock, quantityContainers: credit.units },
            { completeCartons: credit.cartons, totalPacks: credit.units },
        );
        expect(availability).toEqual({ units: 13 * 72, cartons: 13 });
    });
});
