import Big from "big.js";
import { z } from "zod";

// One film roll put on the machine for a packing entry. The weight is typed by hand.
// Every roll except the last must be finished. The last roll's packs are whatever is left.
export const filmRollInputSchema = z.object({
  weightKg: z.string().trim(),
  finished: z.boolean(),
  packs: z.number().int().nonnegative().optional(),
});
export type FilmRollInput = z.infer<typeof filmRollInputSchema>;
export const MAX_FILM_ROLLS = 20;

const kg = (value: Big) => value.toFixed(3);
const count = (value: number) => value.toLocaleString("en-US");

// A finished roll comes out of stock whole and its leftover is loss.
// An unfinished roll gives only the film its packs used. Its leftover is not loss.
export function filmRollUse(input: { name: string; rolls: FilmRollInput[]; totalPacks: number; gramsPerPack: string | null }) {
  let grams = new Big(0);
  try { grams = new Big(input.gramsPerPack || 0); } catch { /* treated as not set */ }
  if (grams.lte(0)) throw new Error(`${input.name}: set the weight of one pack in material setup`);
  if (input.rolls.length === 0) throw new Error(`${input.name}: add the film roll you put on the machine`);
  if (input.rolls.length > MAX_FILM_ROLLS) throw new Error(`${input.name}: at most ${MAX_FILM_ROLLS} rolls in one packing`);
  let packsLeft = input.totalPacks;
  const rolls = input.rolls.map((roll, index) => {
    const label = `${input.name} roll ${index + 1}`;
    const last = index === input.rolls.length - 1;
    if (!/^\d+(?:\.\d{1,3})?$/.test(roll.weightKg) || new Big(roll.weightKg).lte(0)) throw new Error(`${label}: enter the roll weight in KG, up to 3 decimals`);
    if (!last && !roll.finished) throw new Error(`${label}: finish this roll before adding the next one`);
    let packs = packsLeft;
    if (!last) {
      if (roll.packs === undefined || !Number.isSafeInteger(roll.packs) || roll.packs < 0) throw new Error(`${label}: enter the packs made from this roll`);
      if (roll.packs > packsLeft) throw new Error(`${input.name}: packs from finished rolls are more than the ${count(input.totalPacks)} packs packed`);
      packs = roll.packs;
    }
    packsLeft -= packs;
    const weight = new Big(roll.weightKg);
    const filmUsed = grams.times(packs).div(1000).round(3, Big.roundHalfUp);
    if (filmUsed.gt(weight)) throw new Error(`${label}: ${count(packs)} packs need ${kg(filmUsed)} kg but the roll is ${kg(weight)} kg. Check the roll weight or the pack counts.`);
    return {
      position: index + 1, weightKg: kg(weight), finished: roll.finished, packs, filmUsedKg: kg(filmUsed),
      lossKg: kg(roll.finished ? weight.minus(filmUsed) : new Big(0)),
      takenKg: kg(roll.finished ? weight : filmUsed),
      leftKg: kg(roll.finished ? new Big(0) : weight.minus(filmUsed)),
    };
  });
  const sum = (key: "filmUsedKg" | "lossKg" | "takenKg") => kg(rolls.reduce((total, roll) => total.plus(roll[key]), new Big(0)));
  const lossKg = sum("lossKg");
  // Lost film as packs it would have made, so the loss report reads it like before.
  const lossPacks = new Big(lossKg).times(1000).div(grams).round(0, Big.roundDown).toNumber();
  return {
    rolls, filmUsedKg: sum("filmUsedKg"), lossKg, takenKg: sum("takenKg"),
    shoppers: { expected: input.totalPacks + lossPacks, actual: input.totalPacks, loss: lossPacks },
  };
}
