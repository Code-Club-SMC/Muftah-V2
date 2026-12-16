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
  sourceCustomerId: string;
  /** The changes the user saw. Saving is refused if they no longer match. */
  changes: RateChange[];
};

export type UpdateRateGroupInput = {
  id: string;
  name: string;
  addIds: string[];
  removeIds: string[];
  changes: RateChange[];
};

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

/** True when both lists hold the same changes, in any order. */
export function sameChanges(a: RateChange[], b: RateChange[]): boolean {
  const keys = (list: RateChange[]) =>
    list.map((c) => JSON.stringify([c.customerId, c.recipeId, c.from, c.to])).sort().join("\n");
  return keys(a) === keys(b);
}

/** Only distributors can be in a rate group, so any other type also leaves the group. */
export const customerTypeUpdate = (customerType: string) =>
  customerType === "distributor" ? { customerType } : { customerType, rateGroupId: null };
