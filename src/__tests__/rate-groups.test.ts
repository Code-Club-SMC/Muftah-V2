import { describe, expect, it } from "vitest";
import { compareRates, customerTypeUpdate, sameChanges } from "@/lib/sales/rate-groups";

const line = (recipeId: string, pricePerCarton: string) => ({ recipeId, pricePerCarton });

describe("rate group comparison", () => {
  it("finds changed, added and removed rates and leaves out equal ones", () => {
    const khan = [line("chips", "4100.00"), line("nimko", "900.00"), line("papad", "50")];
    const punjab = [line("chips", "4000.00"), line("papad", "50.00"), line("soda", "700.00")];
    expect(compareRates("khan", khan, punjab)).toEqual([
      { customerId: "khan", recipeId: "chips", from: "4100.00", to: "4000.00" },
      { customerId: "khan", recipeId: "nimko", from: "900.00", to: null },
      { customerId: "khan", recipeId: "soda", from: null, to: "700.00" },
    ]);
  });

  it("compares two change lists in any order, and notices a different price", () => {
    const a = { customerId: "khan", recipeId: "chips", from: "4100.00", to: "4000.00" };
    const b = { customerId: "khan", recipeId: "nimko", from: "900.00", to: null };
    expect(sameChanges([a, b], [b, a])).toBe(true);
    expect(sameChanges([a, b], [a])).toBe(false);
    expect(sameChanges([a], [{ ...a, to: "4200.00" }])).toBe(false);
  });

  it("takes a customer out of their group when they stop being a distributor", () => {
    expect(customerTypeUpdate("distributor")).toEqual({ customerType: "distributor" });
    expect(customerTypeUpdate("retailer")).toEqual({ customerType: "retailer", rateGroupId: null });
  });
});
