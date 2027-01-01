// How loose packs go into cartons: part-filled cartons first (oldest first), then new cartons.
// Pure so the screen can preview exactly what the server will do.
export function planBoxing(packs: number, capacity: number, partial: { id: string; currentPacks: number }[]) {
  let left = packs;
  const fills: { id: string; add: number }[] = [];
  for (const carton of partial) {
    if (left === 0) break;
    const add = Math.min(capacity - carton.currentPacks, left);
    if (add > 0) { fills.push({ id: carton.id, add }); left -= add; }
  }
  const newCartons: number[] = [];
  while (left > 0) { const take = Math.min(capacity, left); newCartons.push(take); left -= take; }
  return { fills, newCartons };
}
