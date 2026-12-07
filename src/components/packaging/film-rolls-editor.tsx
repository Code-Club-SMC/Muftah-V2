import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { filmRollUse } from "@/lib/production/film-rolls";
import { emptyFilmRoll, rollsInput, type FilmRollDraft } from "./packing-draft";

const count = (value: number) => value.toLocaleString("en-US");

type Props = { name: string; rolls: FilmRollDraft[]; totalPacks: number; gramsPerPack: string | null; disabled: boolean; onChange: (rolls: FilmRollDraft[]) => void };

// Each roll the operator put on the machine. "Finish roll" adds the next roll.
// The last roll gets the rest of the packs. A finished roll's leftover is loss.
export function FilmRollsEditor({ name, rolls: saved, totalPacks, gramsPerPack, disabled, onChange }: Props) {
  const rolls = saved.length ? saved : [emptyFilmRoll()];
  let result: ReturnType<typeof filmRollUse> | null = null;
  let error = "";
  try { result = filmRollUse({ name, rolls: rollsInput(rolls), totalPacks, gramsPerPack }); }
  catch (caught) { error = caught instanceof Error ? caught.message : "Check the rolls"; }
  const typed = rolls.some((roll) => roll.weightKg.trim() !== "");
  const change = (index: number, patch: Partial<FilmRollDraft>) => onChange(rolls.map((roll, at) => (at === index ? { ...roll, ...patch } : roll)));
  const finish = (index: number) => onChange([...rolls.map((roll, at) => (at === index ? { ...roll, finished: true } : roll)), emptyFilmRoll()]);
  const remove = (index: number) => onChange(rolls.filter((_, at) => at !== index));
  const packsLeft = totalPacks - rolls.slice(0, -1).reduce((sum, roll) => sum + (Number(roll.packs) || 0), 0);

  return (
    <div className="flex flex-col gap-3">
      {rolls.map((roll, index) => {
        const label = `${name} roll ${index + 1}`;
        const last = index === rolls.length - 1;
        const row = result?.rolls[index];
        return (
          <div key={index} className="flex flex-col gap-2 rounded-md border p-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="min-w-16 font-medium">{`Roll ${index + 1}`}</span>
              <Input aria-label={`${label} weight (kg)`} inputMode="decimal" className="w-28" placeholder="Weight" disabled={disabled}
                value={roll.weightKg} onChange={(event) => change(index, { weightKg: event.target.value })} />
              <span className="text-sm">kg</span>
              {last ? (
                <span className="text-sm text-muted-foreground">{`${count(Math.max(packsLeft, 0))} packs (the rest)`}</span>
              ) : (
                <>
                  <Input aria-label={`${label} packs`} inputMode="numeric" className="w-28" placeholder="Packs" disabled={disabled}
                    value={roll.packs} onChange={(event) => change(index, { packs: event.target.value })} />
                  <span className="text-sm">packs from this roll</span>
                </>
              )}
              {last && !roll.finished && (
                <Button type="button" variant="outline" size="sm" aria-label={`Finish ${label}`} disabled={disabled} onClick={() => finish(index)}>Finish roll</Button>
              )}
              {last && roll.finished && (
                <Button type="button" variant="ghost" size="sm" aria-label={`Undo finish ${label}`} disabled={disabled} onClick={() => change(index, { finished: false, packs: "" })}>Undo finish</Button>
              )}
              {last && index > 0 && (
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${label}`} disabled={disabled} onClick={() => remove(index)}>Remove</Button>
              )}
            </div>
            {row && (
              <p className="text-sm text-muted-foreground">
                {row.finished
                  ? `Film in packs ${row.filmUsedKg} kg · Loss ${row.lossKg} kg`
                  : `Film used ${row.filmUsedKg} kg · ${row.leftKg} kg left on the roll, not loss`}
              </p>
            )}
          </div>
        );
      })}
      {result && (
        <p className="text-sm font-medium">{`From stock ${result.takenKg} kg · Loss ${result.lossKg} kg`}</p>
      )}
      {!result && typed && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
