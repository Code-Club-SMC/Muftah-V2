import type { NamedRateChange, RateChange } from "@/lib/sales/rate-groups";

/** "Buy quantityThreshold, get freeUnits free" for one recipe. */
export type DiscountLine = { recipeId: string; quantityThreshold: number; freeUnits: number };

/** One recipe whose discount changes for a member. `from` and `to` are texts like "Buy 10 get 1". */
export type DiscountChange = RateChange;
export type NamedDiscountChange = NamedRateChange;

export type DiscountGroup = {
  id: string;
  name: string;
  members: { id: string; name: string }[];
  rules: DiscountLine[];
};

export type CreateDiscountGroupInput = {
  name: string;
  memberIds: string[];
  rules: DiscountLine[];
  /** The changes the user saw. Saving is refused if they no longer match. */
  changes: DiscountChange[];
};

export type UpdateDiscountGroupInput = {
  id: string;
  name: string;
  addIds: string[];
  removeIds: string[];
  /** The group's whole rule list after this save. */
  rules: DiscountLine[];
  changes: DiscountChange[];
};

export type DiscountGroupPreviewInput = { groupId?: string; name?: string; addIds: string[]; removeIds: string[]; rules: DiscountLine[] };

/** A distributor's own rule that is active and not ended. It may still start in the future. */
export type OpenDiscountRule = DiscountLine & { id: string; effectiveFrom: Date; effectiveTo: Date | null };

const day = (date: Date) => date.toISOString().slice(0, 10);

/** Example: "Buy 10 get 1, Buy 50 get 7 (until 2026-12-31)". Null when there is no rule. */
export function offerText(
  lines: { quantityThreshold: number; freeUnits: number; effectiveFrom?: Date; effectiveTo?: Date | null }[],
  now: Date = new Date(),
): string | null {
  if (!lines.length) return null;
  return [...lines]
    .sort((a, b) => a.quantityThreshold - b.quantityThreshold || a.freeUnits - b.freeUnits)
    .map((line) => {
      const dates = [
        line.effectiveFrom && line.effectiveFrom > now ? `from ${day(line.effectiveFrom)}` : null,
        line.effectiveTo ? `until ${day(line.effectiveTo)}` : null,
      ].filter(Boolean);
      return `Buy ${line.quantityThreshold} get ${line.freeUnits}${dates.length ? ` (${dates.join(", ")})` : ""}`;
    })
    .join(", ");
}

/** Refuses the same buy quantity twice for a recipe, and quantities that are not whole numbers above zero. */
export function checkDiscountLines(lines: DiscountLine[]) {
  const keys = lines.map((line) => `${line.recipeId}:${line.quantityThreshold}`);
  if (new Set(keys).size !== keys.length) throw new Error("A recipe can't have the same buy quantity twice.");
  const whole = (value: number) => Number.isInteger(value) && value > 0;
  if (lines.some((line) => !whole(line.quantityThreshold) || !whole(line.freeUnits))) {
    throw new Error("Enter every buy and free quantity as a whole number above zero.");
  }
}

/**
 * What a group's rules do to one member. Only the group's recipes are touched: the member's rules
 * for them are replaced by the group's, and a recipe in `removed` (taken off the group) loses its rules.
 * A rule that already matches, has started and has no end date is kept, so its history stays in one piece.
 * Example: Ali has Chips "Buy 10 get 1" and Nimko "Buy 5 get 1"; the group sets Chips "Buy 12 get 1".
 * Ali's Chips rule is archived, "Buy 12 get 1" is added, and Nimko stays.
 */
export function memberDiscountPlan(input: {
  customerId: string;
  current: OpenDiscountRule[];
  target: DiscountLine[];
  removed: string[];
  now: Date;
}) {
  const changes: DiscountChange[] = [];
  const archiveIds: string[] = [];
  const inserts: (DiscountLine & { customerId: string })[] = [];
  for (const recipeId of new Set([...input.target.map((line) => line.recipeId), ...input.removed])) {
    const want = input.target.filter((line) => line.recipeId === recipeId);
    const have = input.current.filter((rule) => rule.recipeId === recipeId);
    const kept = new Set<string>();
    const missing = want.filter((line) => {
      const match = have.find((rule) =>
        rule.quantityThreshold === line.quantityThreshold && rule.freeUnits === line.freeUnits &&
        rule.effectiveFrom <= input.now && !rule.effectiveTo);
      if (match) kept.add(match.id);
      return !match;
    });
    const archived = have.filter((rule) => !kept.has(rule.id));
    if (!missing.length && !archived.length) continue;
    changes.push({ customerId: input.customerId, recipeId, from: offerText(have, input.now), to: offerText(want, input.now) });
    archiveIds.push(...archived.map((rule) => rule.id));
    inserts.push(...missing.map((line) => ({ ...line, customerId: input.customerId })));
  }
  return { changes, archiveIds, inserts };
}

/**
 * Two of a distributor's groups must never have rules for the same recipe, or the app could not
 * tell which one to apply. Returns the message for the first overlap, or null.
 */
export function findDiscountClash(input: {
  customerName: string;
  group: { name: string; rules: DiscountLine[] };
  others: { name: string; rules: DiscountLine[] }[];
  recipeName: (id: string) => string;
}): string | null {
  for (const { recipeId } of input.group.rules) {
    const other = input.others.find((candidate) => candidate.rules.some((rule) => rule.recipeId === recipeId));
    if (!other) continue;
    const offer = (rules: DiscountLine[]) => offerText(rules.filter((rule) => rule.recipeId === recipeId));
    return `${input.customerName} can't be in both ${input.group.name} and ${other.name}: both have a discount for ${input.recipeName(recipeId)} (${offer(input.group.rules)} and ${offer(other.rules)}).`;
  }
  return null;
}

/** The group that decides this distributor's discount for a recipe, if any. */
export const discountGroupFor = (groups: DiscountGroup[], customerId: string, recipeId: string | null) =>
  groups.find((group) =>
    group.members.some((member) => member.id === customerId) && group.rules.some((rule) => rule.recipeId === recipeId));
