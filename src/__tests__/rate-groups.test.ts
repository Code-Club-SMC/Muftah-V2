import { describe, expect, it } from "vitest";
import { compareRates, findGroupClash, leavesRateGroups, sameChanges } from "@/lib/sales/rate-groups";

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

  it("takes a customer out of every group when they stop being a distributor", () => {
    expect(leavesRateGroups("retailer")).toBe(true);
    expect(leavesRateGroups("distributor")).toBe(false);
  });
});

describe("a distributor in more than one group", () => {
  const lahore = { id: "g1", name: "Lahore A", rates: [line("r1", "2100")] };
  const karachi = { id: "g2", name: "Karachi B", rates: [line("r1", "2050"), line("r2", "900")] };

  it("finds a recipe priced by two of a distributor's groups and names both prices", () => {
    expect(findGroupClash({ customerName: "Ali Traders", group: karachi, others: [lahore], recipeName: () => "Nice Dishwash 495 ml" }))
      .toBe("Ali Traders can't be in both Karachi B and Lahore A: both price Nice Dishwash 495 ml (Rs 2,050.00 and Rs 2,100.00).");
  });

  it("allows groups that price different recipes, and ignores the group itself", () => {
    const other = { id: "g3", name: "Quetta", rates: [line("r9", "1")] };
    expect(findGroupClash({ customerName: "X", group: karachi, others: [other, karachi], recipeName: (id) => id })).toBeNull();
  });
});
