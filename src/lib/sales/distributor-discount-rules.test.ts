import { describe, expect, it } from "vitest";
import {
  getApplicableDistributorFreeCartons,
  getDistributorRuleQuantity,
  isLooseOnlyRecipe,
} from "./distributor-discount-rules";
import { calculateInvoiceLinePricing } from "./invoice-line-pricing";

describe("schemes on products sold only as loose packs", () => {
  it("treats a product with no carton size as loose only", () => {
    expect(isLooseOnlyRecipe(0)).toBe(true);
    expect(isLooseOnlyRecipe(null)).toBe(true);
    expect(isLooseOnlyRecipe("0")).toBe(true);
    expect(isLooseOnlyRecipe(12)).toBe(false);
  });

  it("counts packs on a loose-only line and cartons on a carton line", () => {
    expect(getDistributorRuleQuantity({ unitType: "units", numberOfUnits: 25, looseOnly: true })).toBe(25);
    expect(getDistributorRuleQuantity({ unitType: "carton", numberOfCartons: 4, looseOnly: false })).toBe(4);
    // Loose packs of a carton product never earn the carton scheme.
    expect(getDistributorRuleQuantity({ unitType: "units", numberOfUnits: 25, looseOnly: false })).toBe(0);
  });

  it("gives free packs and ships them without billing", () => {
    const rules = [{ id: "r", recipeId: "nice-5kg", quantityThreshold: 10, freeUnits: 1 }];
    const { freeCartons, ruleId } = getApplicableDistributorFreeCartons({
      rules,
      recipeId: "nice-5kg",
      numberOfCartons: getDistributorRuleQuantity({ unitType: "units", numberOfUnits: 25, looseOnly: true }),
    });
    expect({ freeCartons, ruleId }).toEqual({ freeCartons: 2, ruleId: "r" });

    const line = calculateInvoiceLinePricing({
      invoiceMode: "distributor",
      unitType: "units",
      numberOfCartons: 0,
      numberOfUnits: 25,
      autoFreeCartons: freeCartons,
      baseCartonRate: 1000,
      containersPerCarton: 1,
      defaultMarginPercent: 10,
    });
    expect(line).toMatchObject({
      chargedUnits: 25,
      dispatchedUnits: 27,
      grossAmount: 27000,
      marginDeduction: 2700,
      schemeDeduction: 1800,
      netAmount: 22500,
    });
  });

  it("leaves a loose line with no free packs unchanged", () => {
    const line = calculateInvoiceLinePricing({
      invoiceMode: "distributor",
      unitType: "units",
      numberOfCartons: 0,
      numberOfUnits: 6,
      baseCartonRate: 1200,
      containersPerCarton: 12,
    });
    expect(line).toMatchObject({ dispatchedUnits: 6, grossAmount: 600, schemeDeduction: 0, netAmount: 600 });
  });
});
