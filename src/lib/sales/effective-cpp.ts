export function effectiveCPP(recipeContainersPerCarton: number): number {
  return recipeContainersPerCarton || 1;
}

/**
 * A saved rate is for one carton, or for one pack when the product has no cartons.
 * Not rounded: the carton rate is rebuilt as pack rate x packs, and a rounded pack
 * rate would turn Rs 2,050 for 12 packs into 170.83 x 12 = Rs 2,049.96.
 */
export function ratePerPack(rate: number | string, containersPerCarton: number | string | null | undefined): number {
  return Number(rate) / effectiveCPP(Number(containersPerCarton ?? 0));
}
