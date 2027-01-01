import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { requireAuthMiddleware } from "@/lib/middlewares";
import { finishRollLateCore, finishRollLateSchema } from "./finish-roll-late-core.server";

export const finishRollLateFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .inputValidator(finishRollLateSchema)
  .handler(async ({ data, context }) => {
    const actor = { id: context.session.user.id, name: context.session.user.name, permissions: context.authContext.permissions };
    const { activity, ...result } = await db.transaction(tx => finishRollLateCore(tx, data, actor));
    await logActivityQuiet(activity);
    return result;
  });
