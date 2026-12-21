import { z } from "zod";
import { lotPickSchema, materialLotPicksSchema } from "@/lib/inventory/material-lots";
import { PACKING_REASONS, POWDER_LOSS_REASONS, reasonCodes } from "@/lib/production/material-use";
import { filmRollInputSchema, type FilmRollInput } from "@/lib/production/film-rolls";

const lineSchema = z.object({
  recipeId: z.string(),
  fullCartons: z.string(),
  partialPacks: z.string(),
  loosePacks: z.string(),
  actualBulk: z.string(),
  varianceReason: z.string(),
});

// carriedRollId is set on roll 1 when it is the roll already on the machine ("" for a new roll).
const filmRollDraftSchema = z.object({ weightKg: z.string(), finished: z.boolean(), packs: z.string(), carriedRollId: z.string().default("") });
export type FilmRollDraft = z.infer<typeof filmRollDraftSchema>;
export type OpenRoll = { id: string; remainingKg: string; batchId: string };
export const emptyFilmRoll = (): FilmRollDraft => ({ weightKg: "", finished: false, packs: "", carriedRollId: "" });
export const carriedFilmRoll = (roll: { id: string; remainingKg: string }): FilmRollDraft => ({ weightKg: roll.remainingKg, finished: false, packs: "", carriedRollId: roll.id });

// The rolls as the operator sees them: the open roll is always roll 1, with its kg left (never typed).
// A saved draft made for another roll (or none) starts again from the roll now on the machine.
export function effectiveRolls(saved: FilmRollDraft[], openRoll: { id: string; remainingKg: string } | null) {
  const stale = saved.length > 0 && (saved[0].carriedRollId || "") !== (openRoll?.id ?? "");
  if (!saved.length || stale) return [openRoll ? carriedFilmRoll(openRoll) : emptyFilmRoll()];
  return saved.map((roll, at) => (at === 0 && openRoll ? { ...roll, weightKg: openRoll.remainingKg } : roll));
}

// Typed rolls as the server reads them. Packs are kept only when they are a whole number.
export function rollsInput(rolls: FilmRollDraft[]): FilmRollInput[] {
  return rolls.map((roll) => ({
    weightKg: roll.weightKg.trim(),
    finished: roll.finished,
    ...(roll.carriedRollId ? { carriedRollId: roll.carriedRollId } : {}),
    ...(/^\d+$/.test(roll.packs.trim()) && Number.isSafeInteger(Number(roll.packs)) ? { packs: Number(roll.packs) } : {}),
  }));
}

export const packingSubmissionSchema = z.object({
  mixingRunId: z.string(),
  requestId: z.string(),
  packedAt: z.string(),
  lines: z.array(
    z.object({
      recipeId: z.string(),
      fullCartons: z.number().int().nonnegative(),
      partialPacks: z.number().int().nonnegative(),
      loosePacks: z.number().int().nonnegative(),
      actualBulk: z.string().optional(),
      varianceReason: z.string().optional(),
    }),
  ),
  lossBulk: z.string(),
  lossReason: z.enum(reasonCodes(POWDER_LOSS_REASONS)).optional(),
  lossNote: z.string().optional(),
  lotPicks: z
    .array(
      materialLotPicksSchema.extend({
        taken: z.string().optional(),
        rolls: z.array(filmRollInputSchema).optional(),
        byCount: z.boolean().optional(),
        reason: z.enum(reasonCodes(PACKING_REASONS)).optional(),
        note: z.string().optional(),
      }),
    )
    .default([]),
});

export const packingDraftSchema = z.object({
  version: z.literal(1),
  requestId: z.string(),
  packedAt: z.string(),
  lines: z.array(lineSchema),
  lossBulk: z.string(),
  lossReason: z.string(),
  lossNote: z.string().default(""),
  // Older drafts saved "used". It is dropped, and the operator types the count again.
  materialUse: z
    .record(z.string(), z.object({
      taken: z.string().default(""),
      reason: z.string().default(""),
      note: z.string().default(""),
      rolls: z.array(filmRollDraftSchema).default([]),
      // KG packaging used by count instead of on a reel. Older drafts are reels.
      byCount: z.boolean().optional(),
    }))
    .default({}),
  // Drafts saved before lots existed have no picks.
  lotPicks: z.record(z.string(), z.array(lotPickSchema)).default({}),
  submitted: packingSubmissionSchema.optional(),
});

export type PackingDraft = z.infer<typeof packingDraftSchema>;
export type PackingDraftLine = z.infer<typeof lineSchema>;
export type PackingSubmission = z.infer<typeof packingSubmissionSchema>;

export function newPackingDraft(): PackingDraft {
  return {
    version: 1,
    requestId: crypto.randomUUID(),
    packedAt: new Date().toISOString(),
    lines: [],
    lossBulk: "",
    lossReason: "",
    lossNote: "",
    materialUse: {},
    lotPicks: {},
  };
}

export function emptyPackingLine(recipeId: string): PackingDraftLine {
  return {
    recipeId,
    fullCartons: "",
    partialPacks: "",
    loosePacks: "",
    actualBulk: "",
    varianceReason: "",
  };
}

export function readPackCount(value: string) {
  if (!/^\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error("Enter a whole number of cartons or packs, zero or more.");
  }
  return Number(value || 0);
}

export function packingLineInput(line: PackingDraftLine) {
  return {
    recipeId: line.recipeId,
    fullCartons: readPackCount(line.fullCartons),
    partialPacks: readPackCount(line.partialPacks),
    loosePacks: readPackCount(line.loosePacks),
    ...(line.actualBulk ? { actualBulk: line.actualBulk } : {}),
    ...(line.varianceReason ? { varianceReason: line.varianceReason } : {}),
  };
}
