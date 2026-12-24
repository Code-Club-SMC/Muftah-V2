import { createServerFn } from "@tanstack/react-start";
import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { recipes } from "@/db/schemas/inventory-schema";
import { discountRules, entityRecipeRates, recipePrices } from "@/db/schemas/sales-erp-schema";
import { distributorDiscountGroupRules } from "@/db/schemas/sales-schema";
import { requireManufacturingManageMiddleware } from "@/lib/middlewares";
import { updateRecipeSchema } from "@/lib/validators/validators";
import { createPackagingFormat } from "./create-packaging-format-core.server";

// A used format cannot change its setup, because stock, packing jobs and sales point at it.
// Instead this creates a new version with the new setup and the old prices, and marks the
// old one as replaced. The old version keeps selling its remaining stock but is no longer packed.
export const replaceRecipeFn = createServerFn({ method: "POST" })
  .middleware([requireManufacturingManageMiddleware])
  .inputValidator(updateRecipeSchema)
  .handler(async ({ data }) => {
    const { id, ...input } = data;
    return await db.transaction(async (tx) => {
      const [old] = await tx.select().from(recipes).where(eq(recipes.id, id)).for("update");
      if (!old || !old.isActive) throw new Error("Packaging Format not found");
      if (old.replacedById) throw new Error("This format was already replaced by a newer version. Open the newer version to change it.");
      if (input.productId !== old.productId) throw new Error("A new version must stay on the same product");

      const created = await createPackagingFormat(tx, input);

      // Carry the selling prices over so the new version can be invoiced straight away.
      const [price] = await tx.select().from(recipePrices).where(eq(recipePrices.recipeId, id));
      if (price) {
        await tx.insert(recipePrices).values({
          recipeId: created.id,
          invoicePricePerPack: price.invoicePricePerPack,
          retailPricePerPack: price.retailPricePerPack,
          updatedById: price.updatedById,
        });
      }
      const rates = await tx.select().from(entityRecipeRates).where(eq(entityRecipeRates.recipeId, id));
      if (rates.length) {
        await tx.insert(entityRecipeRates).values(
          rates.map((rate) => ({
            entityType: rate.entityType,
            entityId: rate.entityId,
            recipeId: created.id,
            pricePerCarton: rate.pricePerCarton,
            updatedById: rate.updatedById,
          })),
        );
      }
      const rules = await tx
        .select()
        .from(discountRules)
        .where(and(isNotNull(discountRules.recipeId), eq(discountRules.recipeId, id)));
      if (rules.length) {
        await tx.insert(discountRules).values(
          rules.map(({ id: _ruleId, createdAt: _createdAt, updatedAt: _updatedAt, ...rule }) => ({
            ...rule,
            recipeId: created.id,
          })),
        );
      }
      const groupRules = await tx
        .select()
        .from(distributorDiscountGroupRules)
        .where(eq(distributorDiscountGroupRules.recipeId, id));
      if (groupRules.length) {
        await tx.insert(distributorDiscountGroupRules).values(
          groupRules.map(({ createdAt: _createdAt, ...rule }) => ({ ...rule, recipeId: created.id })),
        );
      }

      await tx
        .update(recipes)
        .set({ replacedById: created.id, name: `${old.name} (old)` })
        .where(eq(recipes.id, id));

      return created;
    });
  });
