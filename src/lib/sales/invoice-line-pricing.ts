import { roundMoney } from "@/lib/sales/settlement/money";

export { roundMoney };

export type CanonicalInvoicePricingMode = "general" | "distributor";

// `retailer` remains for compatibility with the current invoice flow.
// The canonical engine treats it as `general`.
export type InvoicePricingMode = CanonicalInvoicePricingMode | "retailer";

export type CanonicalInvoiceLinePricingInput = {
  invoiceMode: CanonicalInvoicePricingMode;
  unitType: "carton" | "units";
  numberOfCartons: number;
  numberOfUnits: number;
  manualFreeCartons?: number;
  autoFreeCartons?: number;
  baseCartonRate: number;
  containersPerCarton: number;
  defaultMarginPercent?: number;
  unitCostPerPack?: number;
};

export type InvoiceLinePricingInput = {
  unitType: "carton" | "units";
  numberOfCartons: number;
  numberOfUnits: number;
  discountCartons?: number;
  freeCartons?: number;
  perCartonPrice: number;
  retailPrice: number;
  containersPerCarton: number;
  pricingMode?: InvoicePricingMode;
  marginPercent?: number;
  treatPerCartonPriceAsBaseRate?: boolean;
  unitCostPerPack?: number;
};

export type InvoiceLinePricingBreakdown = {
  invoiceMode: CanonicalInvoicePricingMode;
  unitType: "carton" | "units";
  containersPerCarton: number;
  baseCartonRate: number;
  effectiveCartonRate: number;
  baseUnitRate: number;
  effectiveUnitRate: number;
  orderedCartons: number;
  orderedUnits: number;
  freeCartonsTotal: number;
  chargedCartons: number;
  chargedUnits: number;
  dispatchedUnits: number;
  grossAmount: number;
  marginDeduction: number;
  schemeDeduction: number;
  netAmount: number;
  costOfGoodsSold: number;
  profit: number;
};

export const safeContainersPerCarton = (value: number) => Math.max(1, value || 1);

const toPositiveMoney = (value: number | null | undefined) => roundMoney(Math.max(0, Number(value || 0)));

const toNonNegativeInteger = (value: number | null | undefined) =>
  Math.max(0, Number(value || 0));

export const normalizeInvoicePricingMode = (
  pricingMode: InvoicePricingMode | null | undefined,
): CanonicalInvoicePricingMode => (pricingMode === "distributor" ? "distributor" : "general");

/** The carton price a distributor pays once their margin is taken off. */
export const discountedCartonRate = (cartonRate: number, marginPercent: number) =>
  roundMoney(cartonRate * Math.max(0, 1 - marginPercent / 100));

export function calculateInvoiceLinePricing(
  input: CanonicalInvoiceLinePricingInput,
): InvoiceLinePricingBreakdown {
  const containersPerCarton = safeContainersPerCarton(input.containersPerCarton);
  const invoiceMode = input.invoiceMode;
  const unitType = input.unitType;

  const orderedCartons = unitType === "carton" ? toNonNegativeInteger(input.numberOfCartons) : 0;
  const orderedUnits = unitType === "units" ? toNonNegativeInteger(input.numberOfUnits) : 0;
  const baseCartonRate = toPositiveMoney(input.baseCartonRate);
  const defaultMarginPercent =
    invoiceMode === "distributor" ? Math.max(0, Number(input.defaultMarginPercent || 0)) : 0;
  const effectiveCartonRate =
    invoiceMode === "distributor"
      ? discountedCartonRate(baseCartonRate, defaultMarginPercent)
      : baseCartonRate;

  const baseUnitRate = roundMoney(baseCartonRate / containersPerCarton);
  const effectiveUnitRate = roundMoney(effectiveCartonRate / containersPerCarton);

  const manualFreeCartons =
    unitType === "carton" ? toNonNegativeInteger(input.manualFreeCartons) : 0;
  // A loose line of a product with no cartons can get free packs from a
  // scheme. There one "carton" is one pack (containersPerCarton is 1).
  const autoFreeCartons = toNonNegativeInteger(input.autoFreeCartons);
  const freeCartonsTotal = manualFreeCartons + autoFreeCartons;
  const freeLooseUnits = unitType === "units" ? autoFreeCartons * containersPerCarton : 0;

  if (invoiceMode === "distributor" && unitType === "carton") {
    // Additive model for distributor carton lines:
    // Customer orders N cartons and receives M free cartons.
    // Warehouse ships N + M cartons (dispatchedCartons = orderedCartons + freeCartonsTotal).
    // Customer is billed for N cartons (chargedCartons = orderedCartons).
    // Gross billing = (N + M) * baseCartonRate
    // Margin deduction = (N + M) * (baseCartonRate - effectiveCartonRate)
    // Scheme deduction = M * effectiveCartonRate
    // Net amount = N * effectiveCartonRate
    const chargedCartons = orderedCartons;
    const chargedUnits = chargedCartons * containersPerCarton;
    const dispatchedCartons = orderedCartons + freeCartonsTotal;
    const dispatchedUnits = dispatchedCartons * containersPerCarton;
    const grossCartonsForBilling = dispatchedCartons;
    const grossAmount = roundMoney(grossCartonsForBilling * baseCartonRate);
    const postMarginAmount = roundMoney(grossCartonsForBilling * effectiveCartonRate);
    const marginDeduction = roundMoney(Math.max(0, grossAmount - postMarginAmount));
    const schemeDeduction = roundMoney(freeCartonsTotal * effectiveCartonRate);
    const netAmount = roundMoney(chargedCartons * effectiveCartonRate);

    const unitCostPerPack = Math.max(0, Number(input.unitCostPerPack || 0));
    const costOfGoodsSold = roundMoney(dispatchedUnits * unitCostPerPack);
    const profit = roundMoney(netAmount - costOfGoodsSold);

    return {
      invoiceMode,
      unitType,
      containersPerCarton,
      baseCartonRate,
      effectiveCartonRate,
      baseUnitRate,
      effectiveUnitRate,
      orderedCartons,
      orderedUnits,
      freeCartonsTotal,
      chargedCartons,
      chargedUnits,
      dispatchedUnits,
      grossAmount,
      marginDeduction,
      schemeDeduction,
      netAmount,
      costOfGoodsSold,
      profit,
    };
  }

  const chargedCartons = unitType === "carton" ? Math.max(0, orderedCartons - freeCartonsTotal) : 0;
  const chargedUnits =
    unitType === "carton" ? chargedCartons * containersPerCarton : orderedUnits;
  // Free loose packs ship on top of the ordered packs and are not billed.
  const dispatchedUnits =
    unitType === "carton"
      ? orderedCartons * containersPerCarton
      : orderedUnits + freeLooseUnits;

  const grossAmount =
    unitType === "carton"
      ? roundMoney(orderedCartons * baseCartonRate)
      : roundMoney(dispatchedUnits * baseUnitRate);
  const postMarginAmount =
    unitType === "carton"
      ? roundMoney(orderedCartons * effectiveCartonRate)
      : roundMoney(dispatchedUnits * effectiveUnitRate);
  const marginDeduction = roundMoney(Math.max(0, grossAmount - postMarginAmount));
  const schemeDeduction =
    unitType === "carton"
      ? roundMoney(freeCartonsTotal * effectiveCartonRate)
      : roundMoney(freeLooseUnits * effectiveUnitRate);
  const netAmount =
    unitType === "carton"
      ? roundMoney(chargedCartons * effectiveCartonRate)
      : roundMoney(orderedUnits * effectiveUnitRate);

  const unitCostPerPack = Math.max(0, Number(input.unitCostPerPack || 0));
  const costOfGoodsSold = roundMoney(dispatchedUnits * unitCostPerPack);
  const profit = roundMoney(netAmount - costOfGoodsSold);

  return {
    invoiceMode,
    unitType,
    containersPerCarton,
    baseCartonRate,
    effectiveCartonRate,
    baseUnitRate,
    effectiveUnitRate,
    orderedCartons,
    orderedUnits,
    freeCartonsTotal,
    chargedCartons,
    chargedUnits,
    dispatchedUnits,
    grossAmount,
    marginDeduction,
    schemeDeduction,
    netAmount,
    costOfGoodsSold,
    profit,
  };
}

function resolveLegacyBaseCartonRate(
  input: InvoiceLinePricingInput,
  containersPerCarton: number,
  invoiceMode: CanonicalInvoicePricingMode,
): number {
  const storedPerCartonPrice = toPositiveMoney(input.perCartonPrice);

  if (input.treatPerCartonPriceAsBaseRate) {
    return storedPerCartonPrice;
  }

  if (storedPerCartonPrice > 0) {
    return storedPerCartonPrice;
  }

  if (invoiceMode === "general" && Number(input.retailPrice || 0) > 0) {
    return roundMoney(Math.max(0, Number(input.retailPrice || 0)) * containersPerCarton);
  }

  return storedPerCartonPrice;
}

export function resolveInvoiceLinePricing(
  input: InvoiceLinePricingInput,
): InvoiceLinePricingBreakdown {
  const invoiceMode = normalizeInvoicePricingMode(input.pricingMode);
  const containersPerCarton = safeContainersPerCarton(input.containersPerCarton);
  const shouldApplyMarginFromInput =
    invoiceMode === "distributor" &&
    Boolean(input.treatPerCartonPriceAsBaseRate || Number(input.marginPercent || 0) > 0);

  return calculateInvoiceLinePricing({
    invoiceMode,
    unitType: input.unitType,
    numberOfCartons: input.numberOfCartons || 0,
    numberOfUnits: input.numberOfUnits || 0,
    manualFreeCartons: input.discountCartons || 0,
    autoFreeCartons: input.freeCartons || 0,
    baseCartonRate: resolveLegacyBaseCartonRate(input, containersPerCarton, invoiceMode),
    containersPerCarton,
    defaultMarginPercent: shouldApplyMarginFromInput ? Number(input.marginPercent || 0) : 0,
    unitCostPerPack: input.unitCostPerPack || 0,
  });
}

export function getChargedUnits(input: InvoiceLinePricingInput): number {
  return resolveInvoiceLinePricing(input).chargedUnits;
}

export function getBillableCartons(input: InvoiceLinePricingInput): number {
  return resolveInvoiceLinePricing(input).chargedCartons;
}

export function getRevenuePerPack(input: InvoiceLinePricingInput): number {
  return resolveInvoiceLinePricing(input).effectiveUnitRate;
}

export function calculateLineAmount(input: InvoiceLinePricingInput): number {
  return resolveInvoiceLinePricing(input).netAmount;
}
