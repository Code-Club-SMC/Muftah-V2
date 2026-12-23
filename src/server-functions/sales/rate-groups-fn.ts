import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSalesConfigManageMiddleware, requireSalesConfigViewMiddleware } from "@/lib/middlewares";
import {
  createRateGroupCore,
  deleteRateGroupCore,
  listRateGroupsCore,
  previewRateGroupCore,
  updateRateGroupCore,
} from "@/lib/sales/rate-groups.server";

const id = z.string().min(1);
const name = z.string().trim().min(1, "Enter a group name.").max(80);
const price = z.string().regex(/^\d+\.\d{2}$/).nullable();
const changes = z.array(z.object({ customerId: id, recipeId: id, from: price, to: price }));
const rates = z.array(z.object({ recipeId: id, pricePerCarton: z.string().regex(/^\d+(\.\d{1,2})?$/, "Enter every group price as a number.") })).max(2000);

export const getRateGroupsFn = createServerFn()
  .middleware([requireSalesConfigViewMiddleware])
  .handler(async () => {
    const { db } = await import("@/db");
    return db.transaction((tx) => listRateGroupsCore(tx));
  });

export const previewRateGroupFn = createServerFn()
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) =>
    z
      .object({
        groupId: id.optional(),
        name: z.string().optional(),
        addIds: z.array(id),
        removeIds: z.array(id).default([]),
        rates,
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { db } = await import("@/db");
    return db.transaction((tx) => previewRateGroupCore(tx, data));
  });

export const createRateGroupFn = createServerFn({ method: "POST" })
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) =>
    z
      .object({
        name,
        memberIds: z.array(id).min(1, "Pick at least one distributor."),
        rates,
        changes,
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { db } = await import("@/db");
    const userId = context.authContext?.session?.user?.id ?? null;
    return db.transaction((tx) => createRateGroupCore(tx, data, userId));
  });

export const updateRateGroupFn = createServerFn({ method: "POST" })
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) =>
    z.object({ id, name, addIds: z.array(id), removeIds: z.array(id), rates, changes }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { db } = await import("@/db");
    const userId = context.authContext?.session?.user?.id ?? null;
    return db.transaction((tx) => updateRateGroupCore(tx, data, userId));
  });

export const deleteRateGroupFn = createServerFn({ method: "POST" })
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) => z.object({ id }).parse(input))
  .handler(async ({ data }) => {
    const { db } = await import("@/db");
    return db.transaction((tx) => deleteRateGroupCore(tx, data.id));
  });
