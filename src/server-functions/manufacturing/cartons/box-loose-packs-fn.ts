import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireAuthMiddleware, requireManufacturingViewMiddleware } from "@/lib/middlewares";
import { hasPermission } from "@/lib/rbac";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { boxLoosePacks, boxLoosePacksSchema, loosePacksOverview } from "@/lib/cartons/box-loose-packs.server";

export const getLoosePacksOverviewFn = createServerFn()
  .middleware([requireManufacturingViewMiddleware])
  .inputValidator(z.object({ recipeId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { db } = await import("@/db");
    return db.transaction((tx) => loosePacksOverview(tx, data.recipeId));
  });

// Same permission as topping up a carton.
export const boxLoosePacksFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .inputValidator(boxLoosePacksSchema)
  .handler(async ({ data, context }) => {
    const permissions = context.authContext.permissions;
    if (!(hasPermission(permissions, "manufacturing.carton.topup") || hasPermission(permissions, "manufacturing.run.manage")))
      throw new Error("You do not have permission to pack loose packs into cartons.");
    const { db } = await import("@/db");
    const user = context.session.user;
    const result = await db.transaction((tx) => boxLoosePacks(tx, data, user.id));
    await logActivityQuiet({
      module: "manufacturing", action: "loose_packs_boxed", entityType: "recipe", entityId: data.recipeId,
      actorId: user.id, actorName: user.name,
      description: `${user.name} packed ${data.packs} loose packs into cartons (${result.filled} part-filled carton(s) topped up, ${result.newCartons} new carton(s), empty carton cost Rs ${result.cartonCost})`,
      metadata: { warehouseId: data.warehouseId, packs: data.packs, ...result },
    });
    return result;
  });
