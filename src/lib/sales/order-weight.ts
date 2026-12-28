/** Product kg in one order line, worked out the same way an invoice saves line weight:
 * packs × fill size, with g and ml counted per 1000 and 1 L counted as 1 kg.
 * A half carton is half the packs of a full carton. Unknown fill sizes count as 0. */
export function orderLineWeightKg(line: {
  unitType: string;
  quantity: number;
  containersPerCarton: number | null | undefined;
  fillAmount: string | number | null | undefined;
  fillUnit: string | null | undefined;
}): number {
  const fill = Number(line.fillAmount ?? 0);
  const quantity = Number(line.quantity);
  if (!(fill > 0) || !(quantity > 0)) return 0;

  const perCarton = Number(line.containersPerCarton ?? 0);
  const unitType = line.unitType.trim();
  const packs =
    unitType === "carton" ? quantity * perCarton
    : unitType === "half carton" ? quantity * (perCarton / 2)
    : quantity;

  if (line.fillUnit === "g" || line.fillUnit === "ml") return packs * (fill / 1000);
  if (line.fillUnit === "kg" || line.fillUnit === "L") return packs * fill;
  return 0;
}
