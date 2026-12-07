import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_FILM_ROLLS, filmRollUse } from "@/lib/production/film-rolls";
import { packsWeightKg } from "./material-use-row";
import { emptyFilmRoll, rollsInput, type FilmRollDraft } from "./packing-draft";

const count = (value: number) => value.toLocaleString("en-US");

type Props = { name: string; rolls: FilmRollDraft[]; totalPacks: number; gramsPerPack: string | null; disabled: boolean; onChange: (rolls: FilmRollDraft[]) => void };

// Film rolls put on the machine, shown inside the pack format card.
// "Finish" marks a roll empty, "Add roll" puts the next one on. The last roll gets the rest of the packs.
// A finished roll's leftover is loss.
export function FilmRollsEditor({ name, rolls: saved, totalPacks, gramsPerPack, disabled, onChange }: Props) {
  const rolls = saved.length ? saved : [emptyFilmRoll()];
  let result: ReturnType<typeof filmRollUse> | null = null;
  let error = "";
  try { result = filmRollUse({ name, rolls: rollsInput(rolls), totalPacks, gramsPerPack }); }
  catch (caught) { error = caught instanceof Error ? caught.message : "Check the rolls"; }
  const typed = rolls.some((roll) => roll.weightKg.trim() !== "");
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
        return (
          <div key={index} className="flex flex-wrap items-center gap-2">
            <span className="w-12 text-sm text-muted-foreground">{`Roll ${index + 1}`}</span>
            <Input aria-label={`${label} weight (kg)`} inputMode="decimal" className="h-9 w-20" placeholder="kg" disabled={disabled}
              value={roll.weightKg} onChange={(event) => change(index, { weightKg: event.target.value })} />
            <span className="text-sm text-muted-foreground">kg</span>
            {last ? (
              <span className="w-20 text-sm tabular-nums">{`${count(Math.max(packsLeft, 0))} packs`}</span>
            ) : (
              <Input aria-label={`${label} packs`} inputMode="numeric" className="h-9 w-20" placeholder="packs" disabled={disabled}
                value={roll.packs} onChange={(event) => change(index, { packs: event.target.value })} />
            )}
            {row && (
              <span className="text-sm tabular-nums text-muted-foreground">
                {row.finished ? `Loss ${row.lossKg} kg` : `Left ${row.leftKg} kg`}
              </span>
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        {result && typed && <span className="text-sm font-medium tabular-nums">{`From stock ${result.takenKg} kg · Loss ${result.lossKg} kg`}</span>}
        {!result && typed && <span className="text-sm text-destructive">{error}</span>}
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
