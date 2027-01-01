import Big from "big.js";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_FILM_ROLLS, filmRollUse } from "@/lib/production/film-rolls";
import { lotDateLabel, type LotBalance } from "@/lib/inventory/material-lots";
import { rollLotPicks } from "@/lib/production/film-roll-lot";
import { LOSS_STYLE, packsWeightKg } from "./material-use-row";
import { effectiveRolls, emptyFilmRoll, rollsInput, type FilmRollDraft, type OpenRoll } from "./packing-draft";

const count = (value: number) => value.toLocaleString("en-US");

type Props = {
  name: string; rolls: FilmRollDraft[]; totalPacks: number; gramsPerPack: string | null; disabled: boolean;
  onChange: (rolls: FilmRollDraft[]) => void;
  // The roll already on the machine for this film, continued as roll 1. Null when none.
  openRoll: OpenRoll | null;
  // Stock lots of this film, oldest first: a new roll is taken from them whole.
  lots: LotBalance[];
};

// Where a new roll's kg come from, oldest stock first. Null when stock is short; undefined until a valid weight is typed.
export function newRollLots(lots: LotBalance[], weightKg: string) {
  if (!/^\d+(?:\.\d{1,3})?$/.test(weightKg.trim()) || new Big(weightKg.trim()).lte(0)) return undefined;
  return rollLotPicks(lots, weightKg.trim());
}

// Where KG leaving stock whole comes from, oldest stock first: one lot, or old stock first then newer.
export function OldestLotsNote({ lots, picks, kg }: { lots: LotBalance[]; picks: ReturnType<typeof newRollLots>; kg: string }) {
  if (picks === undefined) return null;
  if (picks === null) return <p className="w-full text-sm text-destructive">{`Not enough stock for ${new Big(kg.trim()).toString()} kg. Check stock.`}</p>;
  if (picks.length === 1) return <p className="w-full text-sm text-muted-foreground">{`From ${lotDateLabel(picks[0], lots)}`}</p>;
  return (
    <p role="alert" className="w-full rounded-md border border-amber-500/50 bg-amber-500/10 px-2 py-1 text-sm text-amber-600">
      {`Old stock first: ${picks.map((lot) => `${new Big(lot.take).toString()} kg from ${lotDateLabel(lot, lots)}`).join(", then ")}.`}
    </p>
  );
}

// Film rolls put on the machine, shown inside the pack format card.
// "Finish" marks a roll empty, "Add roll" puts the next one on. The last roll gets the rest of the packs.
// A finished roll's leftover is loss. The roll already on the machine is roll 1; its kg left can't be typed.
export function FilmRollsEditor({ name, rolls: saved, totalPacks, gramsPerPack, disabled, onChange, openRoll, lots }: Props) {
  const rolls = effectiveRolls(saved, openRoll);
  let result: ReturnType<typeof filmRollUse> | null = null;
  let error = "";
  try { result = filmRollUse({ name, rolls: rollsInput(rolls), totalPacks, gramsPerPack }); }
  catch (caught) { error = caught instanceof Error ? caught.message : "Check the rolls"; }
  const typed = !!openRoll || rolls.some((roll) => roll.weightKg.trim() !== "");
  const needKg = packsWeightKg(String(totalPacks), gramsPerPack);
  const change = (index: number, patch: Partial<FilmRollDraft>) => onChange(rolls.map((roll, at) => (at === index ? { ...roll, ...patch } : roll)));
  const lastIndex = rolls.length - 1;
  const lastRoll = rolls[lastIndex];
  const lastLabel = `${name} roll ${rolls.length}`;
  const packsLeft = totalPacks - rolls.slice(0, -1).reduce((sum, roll) => sum + (Number(roll.packs) || 0), 0);

  return (
    <section aria-label={`${name} rolls`} className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium">{name}</span>
        {needKg && <span className="text-sm text-muted-foreground tabular-nums">{`Needs ${needKg} kg`}</span>}
      </div>
      {rolls.map((roll, index) => {
        const label = `${name} roll ${index + 1}`;
        const last = index === rolls.length - 1;
        const row = result?.rolls[index];
        const carried = !!roll.carriedRollId && !!openRoll;
        const fromLots = carried ? undefined : newRollLots(lots, roll.weightKg);
        return (
          <div key={index} className="flex flex-wrap items-center gap-2">
            <span className="w-12 text-sm text-muted-foreground">{`Roll ${index + 1}`}</span>
            {carried ? (
              <span className="text-sm">{`On the machine · ${new Big(openRoll.remainingKg).toString()} kg left · from ${openRoll.batchId}`}</span>
            ) : (
              <>
                <Input aria-label={`${label} weight (kg)`} inputMode="decimal" className="h-9 w-20" placeholder="kg" disabled={disabled}
                  value={roll.weightKg} onChange={(event) => change(index, { weightKg: event.target.value })} />
                <span className="text-sm text-muted-foreground">kg</span>
              </>
            )}
            {last ? (
              <span className="w-20 text-sm tabular-nums">{`${count(Math.max(packsLeft, 0))} packs`}</span>
            ) : (
              <Input aria-label={`${label} packs`} inputMode="numeric" className="h-9 w-20" placeholder="packs" disabled={disabled}
                value={roll.packs} onChange={(event) => change(index, { packs: event.target.value })} />
            )}
            {row && (
              <span className={row.finished && new Big(row.lossKg).gt(0) ? `${LOSS_STYLE} text-base` : "text-sm tabular-nums text-muted-foreground"}>
                {row.finished ? `Loss ${row.lossKg} kg` : `Left ${row.leftKg} kg`}
              </span>
            )}
            {fromLots === null ? (
              <p className="w-full text-sm text-destructive">{`Not enough stock for a ${new Big(roll.weightKg.trim()).toString()} kg roll. Check stock.`}</p>
            ) : <OldestLotsNote lots={lots} picks={fromLots} kg={roll.weightKg} />}
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        {result && typed && <span className="text-sm font-medium tabular-nums">{`New stock ${result.newStockKg} kg · Loss ${result.lossKg} kg`}</span>}
        {!result && typed && <span className="text-sm text-destructive">{error}</span>}
        {!typed && <span className="text-sm text-destructive">Type the weight of the roll you put on the machine, in kg.</span>}
        <span className="ml-auto flex">
          {!lastRoll.finished && (
            <Button type="button" variant="outline" size="sm" aria-label={`Finish ${lastLabel}`} disabled={disabled} onClick={() => change(lastIndex, { finished: true })}>Finish roll</Button>
          )}
          {lastRoll.finished && rolls.length < MAX_FILM_ROLLS && (
            <Button type="button" variant="outline" size="sm" aria-label={`Add roll after ${lastLabel}`} disabled={disabled} onClick={() => onChange([...rolls, emptyFilmRoll()])}>Add roll</Button>
          )}
          {lastRoll.finished && (
            <Button type="button" variant="ghost" size="sm" aria-label={`Undo finish ${lastLabel}`} disabled={disabled} onClick={() => change(lastIndex, { finished: false, packs: "" })}>Undo</Button>
          )}
          {lastIndex > 0 && (
            <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${lastLabel}`} disabled={disabled} onClick={() => onChange(rolls.slice(0, -1))}>Remove</Button>
          )}
        </span>
      </div>
    </section>
  );
}
