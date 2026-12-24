import Big from "big.js";

export type RateLine = { recipeId: string; pricePerCarton: string };

/** One price that changes when a distributor joins a group. `null` means "no rate". */
export type RateChange = {
  customerId: string;
  recipeId: string;
  from: string | null;
  to: string | null;
};

export type NamedRateChange = RateChange & { customerName: string; recipeName: string };

export type RateGroup = {
  id: string;
  name: string;
  members: { id: string; name: string }[];
  rateCount: number;
};

export type CreateRateGroupInput = {
  name: string;
  memberIds: string[];
  /** The group's price list, set by hand. */
  rates: RateLine[];
  /** The changes the user saw. Saving is refused if they no longer match. */
  changes: RateChange[];
};

export type UpdateRateGroupInput = {
  id: string;
  name: string;
  addIds: string[];
  removeIds: string[];
  /** The group's whole price list after this save. */
  rates: RateLine[];
  changes: RateChange[];
};

export type RateGroupPreviewInput = { groupId?: string; name?: string; addIds: string[]; removeIds: string[]; rates: RateLine[] };

export const ratePrice = (value: string | number) => new Big(value).toFixed(2);

/** What has to change for `current` to become exactly `target`. Unchanged rates are left out. */
export function compareRates(customerId: string, current: RateLine[], target: RateLine[]): RateChange[] {
  const before = new Map(current.map((line) => [line.recipeId, ratePrice(line.pricePerCarton)]));
  const after = new Map(target.map((line) => [line.recipeId, ratePrice(line.pricePerCarton)]));
  return [...new Set([...before.keys(), ...after.keys()])]
    .map((recipeId) => ({
      customerId,
      recipeId,
      from: before.get(recipeId) ?? null,
      to: after.get(recipeId) ?? null,
    }))
    .filter((change) => change.from !== change.to);
}

/**
 * What a group's price list does to one member. Only the group's recipes are touched:
 * each one gets the group price, and a recipe taken off the group loses its price for members
 * who were already in the group. Every other price the member has stays as it is.
 * Example: Inayat has Nice 4 Kg 1,100 and Nice 5 Kg 1,300; the group sets Nice 4 Kg 1,000.
 * Only Nice 4 Kg changes (1,100 to 1,000). Nice 5 Kg stays 1,300.
 */
export function groupRateChanges(input: { customerId: string; current: RateLine[]; target: RateLine[]; removed: string[] }): RateChange[] {
  const before = new Map(input.current.map((line) => [line.recipeId, ratePrice(line.pricePerCarton)]));
  const set = input.target.map((line) => ({ recipeId: line.recipeId, to: ratePrice(line.pricePerCarton) as string | null }));
  const cleared = input.removed.filter((recipeId) => !input.target.some((line) => line.recipeId === recipeId)).map((recipeId) => ({ recipeId, to: null }));
  return [...set, ...cleared]
    .map(({ recipeId, to }) => ({ customerId: input.customerId, recipeId, from: before.get(recipeId) ?? null, to }))
    .filter((change) => change.from !== change.to);
}

/** Refuses a recipe twice or a price that is not a number zero or above. */
export function checkRateLines(rates: RateLine[]) {
  const ids = rates.map((line) => line.recipeId);
  if (new Set(ids).size !== ids.length) throw new Error("Each recipe can have only one group price.");
  for (const line of rates) {
    let price: Big;
    try { price = new Big(line.pricePerCarton); } catch { throw new Error("Enter every group price as a number."); }
    if (price.lt(0)) throw new Error("A group price can't be below zero.");
  }
}

/** True when both lists hold the same changes, in any order. */
export function sameChanges(a: RateChange[], b: RateChange[]): boolean {
  const keys = (list: RateChange[]) =>
    list.map((c) => JSON.stringify([c.customerId, c.recipeId, c.from, c.to])).sort().join("\n");
  return keys(a) === keys(b);
}

/** Only distributors can be in a rate or discount group, so any other type leaves every group. */
export const leavesRateGroups = (customerType: string) => customerType !== "distributor";

export type PricedGroup = { id: string; name: string; rates: RateLine[] };

const rupees = (value: string) =>
  `Rs ${Number(value).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Two of a distributor's groups must never price the same recipe, or the app could not
 * tell which price to charge. Returns the message for the first recipe `group` prices that
 * one of `others` also prices, or null when they don't overlap.
 */
export function findGroupClash(input: {
  customerName: string;
  group: PricedGroup;
  others: PricedGroup[];
  recipeName: (id: string) => string;
}): string | null {
  for (const line of input.group.rates) {
    for (const other of input.others) {
      if (other.id === input.group.id) continue;
      const theirs = other.rates.find((rate) => rate.recipeId === line.recipeId);
      if (theirs) {
        return `${input.customerName} can't be in both ${input.group.name} and ${other.name}: both price ${input.recipeName(line.recipeId)} (${rupees(line.pricePerCarton)} and ${rupees(theirs.pricePerCarton)}).`;
      }
    }
  }
  return null;
}
