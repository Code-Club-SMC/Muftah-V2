import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSalesConfigManageMiddleware, requireSalesConfigViewMiddleware } from "@/lib/middlewares";
import {
  createDiscountGroupCore,
  deleteDiscountGroupCore,
  listDiscountGroupsCore,
  previewDiscountGroupCore,
  updateDiscountGroupCore,
} from "@/lib/sales/discount-groups.server";

const id = z.string().min(1);
const name = z.string().trim().min(1, "Enter a group name.").max(80);
const offer = z.string().nullable();
const changes = z.array(z.object({ customerId: id, recipeId: id, from: offer, to: offer }));
const quantity = z.number().int().positive().max(1_000_000);
const rules = z.array(z.object({ recipeId: id, quantityThreshold: quantity, freeUnits: quantity })).max(2000);

export const getDiscountGroupsFn = createServerFn()
  .middleware([requireSalesConfigViewMiddleware])
  .handler(async () => {
    const { db } = await import("@/db");
    return db.transaction((tx) => listDiscountGroupsCore(tx));
  });

export const previewDiscountGroupFn = createServerFn()
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) =>
    z
      .object({
        groupId: id.optional(),
        name: z.string().optional(),
        addIds: z.array(id),
        removeIds: z.array(id).default([]),
        rules,
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { db } = await import("@/db");
    return db.transaction((tx) => previewDiscountGroupCore(tx, data));
  });

export const createDiscountGroupFn = createServerFn({ method: "POST" })
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) =>
    z
      .object({
        name,
        memberIds: z.array(id).min(1, "Pick at least one distributor."),
        rules,
        changes,
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { db } = await import("@/db");
    const userId = context.authContext?.session?.user?.id ?? null;
    return db.transaction((tx) => createDiscountGroupCore(tx, data, userId));
  });

export const updateDiscountGroupFn = createServerFn({ method: "POST" })
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) =>
    z.object({ id, name, addIds: z.array(id), removeIds: z.array(id), rules, changes }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { db } = await import("@/db");
    const userId = context.authContext?.session?.user?.id ?? null;
    return db.transaction((tx) => updateDiscountGroupCore(tx, data, userId));
  });

export const deleteDiscountGroupFn = createServerFn({ method: "POST" })
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) => z.object({ id }).parse(input))
  .handler(async ({ data }) => {
    const { db } = await import("@/db");
    return db.transaction((tx) => deleteDiscountGroupCore(tx, data.id));
  });
