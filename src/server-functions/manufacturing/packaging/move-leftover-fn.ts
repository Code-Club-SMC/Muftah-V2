import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { requireAuthMiddleware } from "@/lib/middlewares";
import { moveLeftoverCore, moveLeftoverSchema, undoLeftoverMoveCore, undoLeftoverMoveSchema } from "./move-leftover-core.server";

export const moveLeftoverFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .inputValidator(moveLeftoverSchema)
  .handler(async ({ data, context }) => {
    const actor = { id: context.session.user.id, name: context.session.user.name, permissions: context.authContext.permissions };
    const { activity, ...result } = await db.transaction(tx => moveLeftoverCore(tx, data, actor));
    await Promise.all(activity.map(logActivityQuiet));
    return result;
  });

export const undoLeftoverMoveFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .inputValidator(undoLeftoverMoveSchema)
  .handler(async ({ data, context }) => {
    const actor = { id: context.session.user.id, name: context.session.user.name, permissions: context.authContext.permissions };
    const { activity, ...result } = await db.transaction(tx => undoLeftoverMoveCore(tx, data, actor));
    await Promise.all(activity.map(logActivityQuiet));
    return result;
  });
