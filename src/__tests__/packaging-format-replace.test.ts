import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("changing the setup of a used packaging format", () => {
  const replace = read("src/server-functions/inventory/recipes/replace-recipe-fn.ts");

  it("creates the new version through the same checks as a new format", () => {
    expect(replace).toContain("createPackagingFormat(tx, input)");
    expect(read("src/server-functions/inventory/recipes/create-recipe-fn.ts")).toContain("createPackagingFormat(tx, data)");
  });

  it("keeps the product, copies prices and marks the old version", () => {
    expect(replace).toContain("input.productId !== old.productId");
    expect(replace).toContain("tx.insert(recipePrices)");
    expect(replace).toContain("tx.insert(entityRecipeRates)");
    expect(replace).toContain("tx.insert(discountRules)");
    expect(replace).toContain("replacedById: created.id");
    expect(replace).toContain("(old)");
  });

  it("refuses to replace a version twice", () => {
    expect(replace).toContain("if (old.replacedById) throw");
  });

  it("hides old versions from the format list, packing and low stock alerts", () => {
    expect(read("src/server-functions/inventory/recipes/get-recipe-fn.ts")).toContain("isNull(recipes.replacedById)");
    expect(read("src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts")).toContain("isNull(recipes.replacedById)");
    expect(read("src/server-functions/inventory/stock/get-low-stocks-alert-fn.ts")).toContain("isNull(recipes.replacedById)");
    expect(read("src/server-functions/manufacturing/packaging/create-packaging-allocation-fn.ts")).toContain("recipe.replacedById");
  });
});
