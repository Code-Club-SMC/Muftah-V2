import { describe, expect, it } from "vitest";
import { checkDiscountLines, findDiscountClash, memberDiscountPlan, offerText, type OpenDiscountRule } from "@/lib/sales/discount-groups";

const now = new Date("2026-12-24T00:00:00Z");
const line = (recipeId: string, quantityThreshold: number, freeUnits: number) => ({ recipeId, quantityThreshold, freeUnits });
const rule = (id: string, recipeId: string, buy: number, free: number, dates: Partial<OpenDiscountRule> = {}): OpenDiscountRule =>
  ({ id, ...line(recipeId, buy, free), effectiveFrom: new Date("2026-01-01"), effectiveTo: null, ...dates });
const plan = (current: OpenDiscountRule[], target: ReturnType<typeof line>[], removed: string[] = []) =>
  memberDiscountPlan({ customerId: "ali", current, target, removed, now });

describe("discount group rules", () => {
  it("replaces only the group's recipes", () => {
    expect(plan([rule("a", "chips", 10, 1), rule("b", "nimko", 5, 1)], [line("chips", 12, 1)])).toEqual({
      changes: [{ customerId: "ali", recipeId: "chips", from: "Buy 10 get 1", to: "Buy 12 get 1" }],
      archiveIds: ["a"],
      inserts: [{ customerId: "ali", ...line("chips", 12, 1) }],
    });
  });

  it("keeps a matching rule and adds only the missing step", () => {
    const result = plan([rule("a", "chips", 10, 1)], [line("chips", 10, 1), line("chips", 50, 7)]);
    expect(result.archiveIds).toEqual([]);
    expect(result.inserts).toEqual([{ customerId: "ali", ...line("chips", 50, 7) }]);
    expect(plan([rule("a", "chips", 10, 1)], [line("chips", 10, 1)]).changes).toEqual([]);
  });

  it("replaces a matching rule that ends or has not started", () => {
    expect(plan([rule("a", "chips", 10, 1, { effectiveTo: new Date("2026-12-31") })], [line("chips", 10, 1)]).changes[0].from)
      .toBe("Buy 10 get 1 (until 2026-12-31)");
    expect(plan([rule("a", "chips", 10, 1, { effectiveFrom: new Date("2027-01-05") })], [line("chips", 10, 1)]).archiveIds).toEqual(["a"]);
  });

  it("clears a recipe taken off the group", () => {
    expect(plan([rule("a", "chips", 10, 1)], [], ["chips"])).toMatchObject({ changes: [{ from: "Buy 10 get 1", to: null }], archiveIds: ["a"], inserts: [] });
  });

  it("names both groups and both offers in a clash", () => {
    const clash = (theirs: ReturnType<typeof line>[]) => findDiscountClash({
      customerName: "Ali", group: { name: "Sindh", rules: [line("chips", 10, 1)] }, others: [{ name: "Punjab", rules: theirs }], recipeName: () => "Chips",
    });
    expect(clash([line("chips", 20, 3)])).toBe("Ali can't be in both Sindh and Punjab: both have a discount for Chips (Buy 10 get 1 and Buy 20 get 3).");
    expect(clash([line("nimko", 20, 3)])).toBeNull();
  });

  it("refuses repeated and non-whole quantities, and lists steps in order", () => {
    expect(() => checkDiscountLines([line("chips", 10, 1), line("chips", 10, 2)])).toThrow("same buy quantity twice");
    expect(() => checkDiscountLines([line("chips", 1.5, 1)])).toThrow("whole number");
    expect(() => checkDiscountLines([line("chips", 10, 1), line("chips", 50, 7)])).not.toThrow();
    expect(offerText([line("chips", 50, 7), line("chips", 10, 1)])).toBe("Buy 10 get 1, Buy 50 get 7");
  });
});
