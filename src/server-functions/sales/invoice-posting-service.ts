import { createId } from "@paralleldrive/cuid2";
import type { SalesTransaction } from "./settlement-service";
import { customers, invoiceItems, invoices } from "@/db/schemas/sales-schema";
import {
  discountRules,
  entityRecipeRates,
  orders,
  payments,
  priceChangeLog,
  slipRecords,
} from "@/db/schemas/sales-erp-schema";
import {
  finishedGoodsStock,
  recipes,
  warehouses,
} from "@/db/schemas/inventory-schema";
import { stockReconciliationIssues } from "@/db/schemas/offline-sales-schema";
import { cartons } from "@/db/schemas/manufacturing-schema";
import type { CreateInvoiceInput } from "@/db/zod_schemas";
import { GENERAL_RECIPE_RATE_ENTITY_ID } from "@/lib/sales/entity-recipe-rate-config";
import {
  getApplicableDistributorFreeCartons,
  getDistributorRuleQuantity,
  isLooseOnlyRecipe,
} from "@/lib/sales/distributor-discount-rules";
import { effectiveCPP, ratePerPack } from "@/lib/sales/effective-cpp";
import {
  calculateInvoiceLinePricing,
  discountedCartonRate,
  type InvoicePricingMode,
} from "@/lib/sales/invoice-line-pricing";
import { allocateOnlineInvoiceNumber } from "@/lib/sales/invoice-number.server";
import { assignDistributorBillNumbers } from "@/lib/sales/distributor-bill-numbers.server";
import {
  assertSettlementDueDate,
  calculateSettlement,
} from "@/lib/sales/settlement/math";
import { moneyString, roundMoney } from "@/lib/sales/settlement/money";
import {
  FREIGHT_EXPENSE_TYPE,
  freightPaymentSourceId,
  invoiceFreightTotals,
  isFreightDeductedCustomer,
} from "@/lib/sales/freight";
import {
  and,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { lockOrderCommissionTerms } from "./recovery-commission-service";
import { recordInvoiceTimelineEvent } from "./invoice-timeline-log";
import { createInitialPayments } from "./settlement-service";
import { lockFinishedGoods } from "@/lib/production/finished-goods-lock.server";
import { dispatchInvoiceCartons } from "@/lib/cartons/invoice-stock.server";
import { adjustCartonStock } from "@/lib/cartons/stock-adjustment.server";
import { nextDistributorAccountNumber } from "./distributor-account-number.server";

export type PostedInvoice = typeof invoices.$inferSelect;

export type PostInvoiceInput = CreateInvoiceInput & {
  performedById: string;
  source: "online" | "offline_import";
  businessDate: Date;
  publicInvoiceNumber?: string;
  stockPolicy: "strict" | "offline_reconcile";
  creditPolicy: "block" | "warn";
  pricingPolicy: "live" | "signed_snapshot";
  offlineSalesSlotId?: string;
  offlineSaleType?: "direct_distributor" | "direct_retailer" | "booked_order";
  commissionPolicy?: "normal" | "suppress";
  signedLineSnapshots?: Array<{
    stagedItemId: string;
    recipeId: string;
    baseCartonPrice: number;
    /** The distributor's margin the line amount already has taken off. */
    marginPercent?: number;
    freeCartons: number;
    chargedUnits: number;
    dispatchedUnits: number;
    lineAmount: number;
    wacPerPack: number;
    stockUnitsSnapshot: number;
  }>;
};

const getInvoicePricingMode = (
  customerType: string | null | undefined,
): InvoicePricingMode =>
  customerType === "distributor" ? "distributor" : "retailer";

const resolveFactoryFloorWarehouse = async (tx: SalesTransaction) => {
  const factoryFloorWarehouse = await tx.query.warehouses.findFirst({
    where: and(eq(warehouses.type, "factory_floor"), eq(warehouses.isActive, true)),
    columns: { id: true, name: true },
  });

  if (!factoryFloorWarehouse) {
    throw new Error(
      "Factory floor warehouse not found. Create a warehouse with type 'factory_floor' first.",
    );
  }

  return factoryFloorWarehouse;
};

const resolveInvoiceStockWarehouse = async (
  tx: SalesTransaction,
  input: PostInvoiceInput,
) => {
  if (input.source === "online") return await resolveFactoryFloorWarehouse(tx);
  const signedWarehouse = await tx.query.warehouses.findFirst({
    where: and(
      eq(warehouses.id, input.warehouseId),
      eq(warehouses.type, "factory_floor"),
    ),
    columns: { id: true, name: true },
  });
  if (!signedWarehouse) {
    throw new Error("Signed offline factory warehouse is no longer available");
  }
  return signedWarehouse;
};

const OPERATIONAL_CARTON_STATUSES = [
  "PARTIAL",
  "COMPLETE",
  "SEALED",
  "ON_HOLD",
] as const;

const UNSALEABLE_CARTON_STATUSES = [
  "RETIRED",
  "DISPATCHED",
  "ARCHIVED",
  "ON_HOLD",
] as const;

type CartonInventorySnapshot = {
  physicalTotalCartons: number;
  physicalTotalPacks: number;
  sellableCompleteCartons: number;
  sellableTotalPacks: number;
};

const getCartonInventorySnapshot = async ({
  tx,
  warehouseId,
  recipeId,
  containersPerCarton,
}: {
  tx: any;
  warehouseId: string;
  recipeId: string;
  containersPerCarton: number;
}): Promise<CartonInventorySnapshot> => {
  const [physicalRow] = await tx
    .select({
      physicalTotalCartons: sql<number>`COALESCE(COUNT(*), 0)::int`,
      physicalTotalPacks: sql<number>`COALESCE(SUM(${cartons.currentPacks}), 0)::int`,
    })
    .from(cartons)
    .where(
      and(
        eq(cartons.warehouseId, warehouseId),
        eq(cartons.recipeId, recipeId),
        inArray(
          cartons.status,
          OPERATIONAL_CARTON_STATUSES as unknown as string[],
        ),
      ),
    );

  const [sellableRow] = await tx
    .select({
      sellableCompleteCartons: sql<number>`COALESCE(SUM(CASE WHEN ${cartons.status} IN ('COMPLETE', 'SEALED') AND ${cartons.capacity} = ${containersPerCarton} AND ${cartons.currentPacks} = ${containersPerCarton} THEN 1 ELSE 0 END), 0)::int`,
      sellableTotalPacks: sql<number>`COALESCE(SUM(${cartons.currentPacks}), 0)::int`,
    })
    .from(cartons)
    .where(
      and(
        eq(cartons.warehouseId, warehouseId),
        eq(cartons.recipeId, recipeId),
        notInArray(
          cartons.status,
          UNSALEABLE_CARTON_STATUSES as unknown as string[],
        ),
      ),
    );

  return {
    physicalTotalCartons: Number(physicalRow?.physicalTotalCartons ?? 0),
    physicalTotalPacks: Number(physicalRow?.physicalTotalPacks ?? 0),
    sellableCompleteCartons: Number(sellableRow?.sellableCompleteCartons ?? 0),
    sellableTotalPacks: Number(sellableRow?.sellableTotalPacks ?? 0),
  };
};

const buildFinishedGoodsAvailability = ({
  stock,
  containersPerCarton,
  cartonSnapshot,
}: {
  stock: any;
  containersPerCarton: number;
  cartonSnapshot: CartonInventorySnapshot | null;
}) => {
  const looseUnits = Number(stock.quantityContainers ?? 0);
  const hasManagedCartons =
    stock.recipe?.cartonPackagingId != null && containersPerCarton > 0;

  if (!hasManagedCartons || !cartonSnapshot) {
    const totalUnits =
      Number(stock.quantityCartons ?? 0) * containersPerCarton + looseUnits;

    return {
      physicalTotalUnits: totalUnits,
      sellableTotalUnits: totalUnits,
      sellableCompleteCartons: Number(stock.quantityCartons ?? 0),
    };
  }

  return {
    physicalTotalUnits: cartonSnapshot.physicalTotalPacks + Number(stock.quantityOutsidePacks ?? 0),
    sellableTotalUnits: cartonSnapshot.sellableTotalPacks + Number(stock.quantityOutsidePacks ?? 0),
    sellableCompleteCartons: cartonSnapshot.sellableCompleteCartons,
  };
};

const resolveStockUnitCostPerPack = ({
  weightedAverageCostPerPack,
  configuredPricePerPack,
  estimatedCostPerContainer,
  fallbackPerCartonPrice,
  containersPerCarton,
}: {
  weightedAverageCostPerPack?: string | number | null;
  configuredPricePerPack?: number | null;
  estimatedCostPerContainer?: string | number | null;
  fallbackPerCartonPrice: number;
  containersPerCarton: number;
}): number => {
  const weightedAverageCost = Number(weightedAverageCostPerPack);
  if (
    weightedAverageCostPerPack != null &&
    Number.isFinite(weightedAverageCost) &&
    weightedAverageCost >= 0
  ) {
    return weightedAverageCost;
  }

  const configuredPrice = Number(configuredPricePerPack ?? 0);
  if (configuredPrice > 0) return configuredPrice;

  const estimatedCost = Number(estimatedCostPerContainer ?? 0);
  if (estimatedCost > 0) return estimatedCost;

  return containersPerCarton > 0
    ? fallbackPerCartonPrice / containersPerCarton
    : 0;
};

const resolveConfiguredBaseCartonRate = ({
  configuredPricePerPack,
  itemPerCartonPrice,
  containersPerCarton,
  preferConfiguredRate = false,
}: {
  configuredPricePerPack?: number | null;
  itemPerCartonPrice?: number | null;
  containersPerCarton: number;
  preferConfiguredRate?: boolean;
}): number => {
  const configuredRatePerPack = Number(configuredPricePerPack ?? 0);
  const configuredCartonRate =
    configuredRatePerPack > 0
      ? roundMoney(configuredRatePerPack * containersPerCarton)
      : 0;

  if (preferConfiguredRate && configuredCartonRate > 0) {
    return configuredCartonRate;
  }

  const itemRate = Number(itemPerCartonPrice ?? 0);
  if (itemRate > 0) return roundMoney(itemRate);

  return configuredCartonRate;
};

const calculateLineWeightKg = (
  dispatchedUnits: number,
  fillAmount: string | number | null | undefined,
  fillUnit: string | null | undefined,
) => {
  const normalizedFillAmount = Number(fillAmount ?? 0);
  if (!(normalizedFillAmount > 0) || dispatchedUnits <= 0) return 0;

  if (fillUnit === "g" || fillUnit === "ml") {
    return dispatchedUnits * (normalizedFillAmount / 1000);
  }

  if (fillUnit === "kg" || fillUnit === "L") {
    return dispatchedUnits * normalizedFillAmount;
  }

  return 0;
};

type InvoiceMutationItem = CreateInvoiceInput["items"][number];

type InvoiceLineResolution = {
  item: InvoiceMutationItem;
  stock: any;
  containersPerCarton: number;
  chargedUnits: number;
  requestedUnits: number;
  discountUnits: number;
  manualDiscountCartons: number;
  discountFreeCartons: number;
  totalDispatchedUnits: number;
  baseCartonRate: number;
  unitCostPerPack: number;
  cogsPerUnit: number;
  cogsTotal: number;
  tpPrice: number | null;
  marginPercent: number | null;
  discountRuleId: string | null;
  lineAmount: number;
  pricingBreakdown: ReturnType<typeof calculateInvoiceLinePricing>;
  lineWeightKg: number;
  fillAmountSnapshot: number;
  fillUnitSnapshot: string | null;
  productId: string | null;
  unitMargin: number;
  sourceBaseCartonRate: number;
  stockRecordExists: boolean;
  liveAvailableUnits: number;
  deductedUnits: number;
  deficitUnits: number;
  stockUnitsSnapshot: number;
  stagedItemId: string | null;
};

export const buildConfiguredRecipePriceMap = async ({
  tx,
  customerType,
  customerId,
  orderBookerId,
}: {
  tx: any;
  customerType: string | null | undefined;
  customerId: string;
  orderBookerId?: string | null;
}) => {
  const [allRecipePrices, allRecipes, scopedEntityRates] = await Promise.all([
    tx.query.recipePrices.findMany(),
    tx.query.recipes.findMany({
      columns: { id: true, containersPerCarton: true },
    }),
    customerType === "distributor"
      ? tx.query.entityRecipeRates.findMany({
          where: and(
            eq(entityRecipeRates.entityType, "distributor"),
            eq(entityRecipeRates.entityId, customerId),
          ),
        })
      : tx.query.entityRecipeRates.findMany({
          where: orderBookerId
            ? or(
                and(
                  eq(entityRecipeRates.entityType, "general"),
                  eq(entityRecipeRates.entityId, GENERAL_RECIPE_RATE_ENTITY_ID),
                ),
                and(
                  eq(entityRecipeRates.entityType, "order_booker"),
                  eq(entityRecipeRates.entityId, orderBookerId),
                ),
              )
            : and(
                eq(entityRecipeRates.entityType, "general"),
                eq(entityRecipeRates.entityId, GENERAL_RECIPE_RATE_ENTITY_ID),
              ),
        }),
  ]);

  const recipePriceMap = new Map(
    (allRecipePrices as any[]).map((rp: any) => [
      rp.recipeId,
      Number(rp.invoicePricePerPack),
    ]),
  );
  const recipeContainersMap = new Map(
    (allRecipes as any[]).map((recipe: any) => [
      recipe.id,
      Number(recipe.containersPerCarton ?? 0),
    ]),
  );
  const applyEntityRate = (rate: any) => {
    recipePriceMap.set(
      rate.recipeId,
      ratePerPack(rate.pricePerCarton, recipeContainersMap.get(rate.recipeId)),
    );
  };

  if (customerType === "distributor") {
    for (const rate of scopedEntityRates) {
      applyEntityRate(rate);
    }
    return recipePriceMap;
  }

  const generalRates = scopedEntityRates.filter(
    (rate: any) => rate.entityType === "general",
  );
  const orderBookerRates = scopedEntityRates.filter(
    (rate: any) => rate.entityType === "order_booker",
  );

  const applyEntityRates = (rates: any[]) => {
    for (const rate of rates) {
      applyEntityRate(rate);
    }
  };

  applyEntityRates(generalRates);
  applyEntityRates(orderBookerRates);

  return recipePriceMap;
};

const resolveCanonicalInvoiceLine = ({
  item,
  stock,
  containersPerCarton,
  pricingMode,
  configuredPricePerPack,
  customerDefaultMargin,
  manualDiscountCartons,
  autoFreeCartons,
  discountRuleId,
  preferConfiguredRate,
}: {
  item: InvoiceMutationItem;
  stock: any;
  containersPerCarton: number;
  pricingMode: InvoicePricingMode;
  configuredPricePerPack?: number | null;
  customerDefaultMargin?: number | null;
  manualDiscountCartons: number;
  autoFreeCartons: number;
  discountRuleId: string | null;
  preferConfiguredRate?: boolean;
}): InvoiceLineResolution => {
  const baseCartonRate = resolveConfiguredBaseCartonRate({
    configuredPricePerPack,
    itemPerCartonPrice: item.perCartonPrice,
    containersPerCarton,
    preferConfiguredRate,
  });

  const unitCostPerPack = resolveStockUnitCostPerPack({
    weightedAverageCostPerPack: stock.weightedAverageCostPerPack,
    configuredPricePerPack,
    estimatedCostPerContainer: stock.recipe.estimatedCostPerContainer,
    fallbackPerCartonPrice: baseCartonRate || item.perCartonPrice,
    containersPerCarton,
  });

  const appliedMarginPercent =
    pricingMode === "distributor" && !item.preserveStoredDistributorRate
      ? Number(customerDefaultMargin ?? 0)
      : 0;

  const pricingBreakdown = calculateInvoiceLinePricing({
    invoiceMode: pricingMode === "distributor" ? "distributor" : "general",
    unitType: item.unitType,
    numberOfCartons: item.numberOfCartons,
    numberOfUnits: item.numberOfUnits,
    manualFreeCartons: manualDiscountCartons,
    autoFreeCartons,
    baseCartonRate,
    containersPerCarton,
    defaultMarginPercent: appliedMarginPercent,
    unitCostPerPack,
  });

  const cogsPerUnit = unitCostPerPack;
  const cogsTotal = roundMoney(pricingBreakdown.dispatchedUnits * cogsPerUnit);
  const revenuePerUnit =
    pricingBreakdown.chargedUnits > 0
      ? pricingBreakdown.netAmount / pricingBreakdown.chargedUnits
      : 0;
  const unitMargin = roundMoney(revenuePerUnit - cogsPerUnit);
  const fillAmountSnapshot = Number(stock.recipe.fillAmount ?? 0);
  const fillUnitSnapshot = stock.recipe.fillUnit
    ? String(stock.recipe.fillUnit)
    : null;
  const lineWeightKg = calculateLineWeightKg(
    pricingBreakdown.dispatchedUnits,
    fillAmountSnapshot,
    fillUnitSnapshot,
  );

  return {
    item,
    stock,
    containersPerCarton,
    chargedUnits: pricingBreakdown.chargedUnits,
    requestedUnits: pricingBreakdown.dispatchedUnits,
    discountUnits:
      (manualDiscountCartons + autoFreeCartons) * containersPerCarton,
    manualDiscountCartons,
    discountFreeCartons: autoFreeCartons,
    totalDispatchedUnits: pricingBreakdown.dispatchedUnits,
    baseCartonRate: pricingBreakdown.baseCartonRate,
    unitCostPerPack,
    cogsPerUnit,
    cogsTotal,
    tpPrice: null,
    marginPercent: appliedMarginPercent > 0 ? appliedMarginPercent : null,
    discountRuleId,
    lineAmount: pricingBreakdown.netAmount,
    pricingBreakdown,
    lineWeightKg,
    fillAmountSnapshot,
    fillUnitSnapshot,
    productId: stock.recipe.productId,
    unitMargin,
    sourceBaseCartonRate: Number(item.perCartonPrice || 0),
    stockRecordExists: true,
    liveAvailableUnits: 0,
    deductedUnits: pricingBreakdown.dispatchedUnits,
    deficitUnits: 0,
    stockUnitsSnapshot: 0,
    stagedItemId: null,
  };
};

export async function postInvoice(
  tx: SalesTransaction,
  input: PostInvoiceInput,
): Promise<PostedInvoice> {
  const data = input;
  const userId = input.performedById;

  // ── Inline customer creation ─────────────────────────────────────────
  let customerId = data.customerId;
  if (
    input.source === "offline_import" &&
    input.offlineSaleType === "direct_distributor" &&
    !customerId
  ) {
    throw new Error("Offline invoice requires an existing distributor");
  }
  if (!customerId && data.customerName) {
    const newCustomerType = data.customerType || "retailer";
    const [newCustomer] = await tx
      .insert(customers)
      .values({
        accountNumber:
          newCustomerType === "distributor" ? await nextDistributorAccountNumber(tx) : null,
        name: data.customerName,
        mobileNumber: data.customerMobile,
        cnic: data.customerCnic,
        city: data.customerCity,
        state: data.customerState,
        bankAccount: data.customerBankAccount,
        customerType: newCustomerType,
        salesmanId: data.salesmanId || null,
      })
      .returning();
    customerId = newCustomer.id;
  }

  if (!customerId) {
    throw new Error("Customer is required to create an invoice.");
  }

  // Fetch customer for default margin
  const customerRecord = await tx.query.customers.findFirst({
    where: eq(customers.id, customerId),
    columns: { defaultMargin: true, customerType: true },
  });
  if (
    input.source === "offline_import" &&
    input.offlineSaleType === "direct_distributor" &&
    customerRecord?.customerType !== "distributor"
  ) {
    throw new Error("Offline invoice requires an existing distributor");
  }
  const customerDefaultMargin = customerRecord?.defaultMargin
    ? Number(customerRecord.defaultMargin)
    : null;
  const pricingMode = getInvoicePricingMode(customerRecord?.customerType);
  const freightDeducted = isFreightDeductedCustomer(customerRecord?.customerType);
  const factoryFloorWarehouse = await resolveInvoiceStockWarehouse(tx, input);
  const stockWarehouseId = factoryFloorWarehouse.id;

  let orderBookerId: string | null = null;
  let linkedOrderStatus: string | null = null;
  let linkedOrderFulfilledAmount = 0;
  if (data.orderId) {
    const linkedOrder = await tx.query.orders.findFirst({
      where: eq(orders.id, data.orderId),
      columns: {
        id: true,
        orderBookerId: true,
        status: true,
        fulfilledAmount: true,
      },
    });
    if (!linkedOrder) {
      throw new Error("Linked order not found.");
    }

    if (linkedOrder.status === "returned") {
      throw new Error("Returned orders cannot be converted into invoices.");
    }

    const existingLinkedInvoice = await tx.query.invoices.findFirst({
      where: and(
        eq(invoices.orderId, data.orderId),
        eq(invoices.status, "saved"),
      ),
      columns: { id: true, invoiceNumber: true },
    });

    if (existingLinkedInvoice) {
      throw new Error(
        `Order already converted to invoice ${existingLinkedInvoice.invoiceNumber}.`,
      );
    }

    orderBookerId = linkedOrder.orderBookerId;
    linkedOrderStatus = linkedOrder.status;
    linkedOrderFulfilledAmount = Number(linkedOrder.fulfilledAmount ?? 0);
  }

  // Fetch distributor-only active free-unit rules + server-authoritative recipe rates
  const [distributorDiscountRules, recipePriceMap] =
    input.pricingPolicy === "signed_snapshot"
      ? [[], new Map<string, number>()]
      : await Promise.all([
          tx.query.discountRules.findMany({
            where: and(
              eq(discountRules.customerId, customerId),
              eq(discountRules.ruleType, "free_units"),
              eq(discountRules.isActive, true),
              lte(discountRules.effectiveFrom, new Date()),
              or(
                isNull(discountRules.effectiveTo),
                gte(discountRules.effectiveTo, new Date()),
              ),
            ),
          }),
          buildConfiguredRecipePriceMap({
            tx,
            customerType: customerRecord?.customerType,
            customerId,
            orderBookerId,
          }),
        ]);

  // Cache discount rules by recipeId for fast lookup
  const discountRulesByRecipe = new Map<
    string,
    typeof distributorDiscountRules
  >();
  for (const rule of distributorDiscountRules) {
    if (!rule.recipeId) continue;
    if (!discountRulesByRecipe.has(rule.recipeId)) {
      discountRulesByRecipe.set(rule.recipeId, []);
    }
    discountRulesByRecipe.get(rule.recipeId)!.push(rule);
  }

  // ── Single-pass: validate stock + resolve prices + compute totals ─────
  const lineResolutions: InvoiceLineResolution[] = [];
  let totalAmount = 0;
  let totalWeightKg = 0;

  const reservedUnitsByRecipe = new Map<string, number>();
  const reservedCartonsByRecipe = new Map<string, number>();
  const cartonSnapshotByRecipe = new Map<string, CartonInventorySnapshot>();
  await lockFinishedGoods(tx, stockWarehouseId, data.items.map(item => item.recipeId));

  for (const [itemIndex, item] of data.items.entries()) {
    let stock: any = await tx.query.finishedGoodsStock.findFirst({
      where: and(
        eq(finishedGoodsStock.warehouseId, stockWarehouseId),
        item.recipeId
          ? eq(finishedGoodsStock.recipeId, item.recipeId)
          : undefined,
      ),
      with: { recipe: true },
    });

    const stockRecordExists = Boolean(stock);
    if (!stock && input.stockPolicy === "offline_reconcile" && item.recipeId) {
      const recipe = await tx.query.recipes.findFirst({
        where: eq(recipes.id, item.recipeId),
      });
      if (recipe) {
        stock = {
          warehouseId: stockWarehouseId,
          recipeId: item.recipeId,
          quantityCartons: 0,
          quantityContainers: 0,
          weightedAverageCostPerPack: null,
          recipe,
        };
      }
    }

    if (!stock) {
      throw new Error(`Stock record not found for "${item.pack}"`);
    }
    const signedLine = input.signedLineSnapshots?.[itemIndex];
    if (signedLine && signedLine.recipeId !== item.recipeId) {
      throw new Error(
        `Signed offline line identity is invalid for "${item.pack}"`,
      );
    }
    if (input.pricingPolicy === "signed_snapshot" && !signedLine) {
      throw new Error(`Signed offline pricing is missing for "${item.pack}"`);
    }

    const containersPerCarton = effectiveCPP(
      stock.recipe.containersPerCarton ?? 0,
    );
    const recipeId = item.recipeId;
    const cartonSnapshot =
      recipeId &&
      stock.recipe?.cartonPackagingId != null &&
      containersPerCarton > 0
        ? (cartonSnapshotByRecipe.get(recipeId) ??
          (await getCartonInventorySnapshot({
            tx,
            warehouseId: stockWarehouseId,
            recipeId,
            containersPerCarton,
          })))
        : null;

    if (recipeId && cartonSnapshot && !cartonSnapshotByRecipe.has(recipeId)) {
      cartonSnapshotByRecipe.set(recipeId, cartonSnapshot);
    }

    // Block custom pack sizes to prevent inventory corruption
    if (item.packsPerCarton && item.packsPerCarton !== containersPerCarton) {
      throw new Error(
        `Custom pack sizes are not allowed. Recipe "${item.pack}" uses ${containersPerCarton} per carton, but invoice specifies ${item.packsPerCarton}.`,
      );
    }

    const availability = buildFinishedGoodsAvailability({
      stock,
      containersPerCarton,
      cartonSnapshot,
    });
    const totalAvailableUnits =
      input.stockPolicy === "offline_reconcile"
        ? availability.physicalTotalUnits
        : availability.sellableTotalUnits;

    const manualDiscountCartons =
      item.unitType === "carton" ? Math.max(0, item.discountCartons ?? 0) : 0;

    if (
      item.unitType === "carton" &&
      manualDiscountCartons > item.numberOfCartons
    ) {
      throw new Error(
        `Manual free cartons cannot exceed entered cartons for "${item.pack}".`,
      );
    }

    // ── Discount rule evaluation (distributor-specific, buy-N-get-M-free) ──
    let discountFreeCartons = 0;
    let matchedDiscountRuleId: string | null = null;

    const ruleQuantity = getDistributorRuleQuantity({
      unitType: item.unitType,
      numberOfCartons: item.numberOfCartons,
      numberOfUnits: item.numberOfUnits,
      looseOnly: isLooseOnlyRecipe(stock.recipe.containersPerCarton),
    });

    if (input.pricingPolicy === "signed_snapshot") {
      discountFreeCartons = Math.max(0, signedLine?.freeCartons ?? 0);
    } else if (ruleQuantity > 0) {
      const recipeRules = discountRulesByRecipe.get(item.recipeId) || [];
      const ruleResolution = getApplicableDistributorFreeCartons({
        rules: recipeRules,
        recipeId: item.recipeId,
        numberOfCartons: ruleQuantity,
        manualFreeCartons: manualDiscountCartons,
      });
      matchedDiscountRuleId = ruleResolution.ruleId;
      discountFreeCartons = Math.max(0, ruleResolution.freeCartons);
    }

    let lineResolution = resolveCanonicalInvoiceLine({
      item,
      stock,
      containersPerCarton,
      pricingMode,
      configuredPricePerPack:
        input.pricingPolicy === "signed_snapshot"
          ? undefined
          : recipePriceMap.get(item.recipeId),
      customerDefaultMargin,
      manualDiscountCartons,
      autoFreeCartons: discountFreeCartons,
      discountRuleId: matchedDiscountRuleId,
      preferConfiguredRate:
        input.pricingPolicy !== "signed_snapshot" &&
        !item.isPriceOverride &&
        !item.preserveStoredDistributorRate,
    });

    if (signedLine) {
      const signedMargin = signedLine.marginPercent ?? 0;
      const signedNetPrice = signedMargin > 0
        ? discountedCartonRate(signedLine.baseCartonPrice, signedMargin)
        : roundMoney(signedLine.baseCartonPrice);
      const signedGross = signedMargin > 0
        ? roundMoney((signedLine.chargedUnits / containersPerCarton) * signedLine.baseCartonPrice)
        : signedLine.lineAmount;
      const signedPricing = {
        ...lineResolution.pricingBreakdown,
        baseCartonRate: roundMoney(signedLine.baseCartonPrice),
        effectiveCartonRate: signedNetPrice,
        baseUnitRate: roundMoney(
          signedLine.baseCartonPrice / containersPerCarton,
        ),
        effectiveUnitRate: roundMoney(signedNetPrice / containersPerCarton),
        freeCartonsTotal: signedLine.freeCartons,
        chargedCartons: item.unitType === "carton" ? item.numberOfCartons : 0,
        chargedUnits: signedLine.chargedUnits,
        dispatchedUnits: signedLine.dispatchedUnits,
        grossAmount: signedGross,
        marginDeduction: roundMoney(Math.max(0, signedGross - signedLine.lineAmount)),
        schemeDeduction: 0,
        netAmount: signedLine.lineAmount,
        costOfGoodsSold: roundMoney(
          signedLine.dispatchedUnits * signedLine.wacPerPack,
        ),
        profit: roundMoney(
          signedLine.lineAmount -
            signedLine.dispatchedUnits * signedLine.wacPerPack,
        ),
      };
      if (
        roundMoney(Number(item.perCartonPrice)) !==
          roundMoney(signedLine.baseCartonPrice) ||
        signedLine.chargedUnits < 0 ||
        signedLine.dispatchedUnits < signedLine.chargedUnits ||
        roundMoney(signedLine.lineAmount) < 0
      ) {
        throw new Error(`Signed offline line is invalid for "${item.pack}"`);
      }
      lineResolution = {
        ...lineResolution,
        chargedUnits: signedLine.chargedUnits,
        requestedUnits: signedLine.dispatchedUnits,
        discountUnits: signedLine.freeCartons * containersPerCarton,
        discountFreeCartons: signedLine.freeCartons,
        totalDispatchedUnits: signedLine.dispatchedUnits,
        baseCartonRate: signedLine.baseCartonPrice,
        marginPercent: signedMargin > 0 ? signedMargin : null,
        unitCostPerPack: signedLine.wacPerPack,
        cogsPerUnit: signedLine.wacPerPack,
        cogsTotal: roundMoney(
          signedLine.dispatchedUnits * signedLine.wacPerPack,
        ),
        lineAmount: signedLine.lineAmount,
        pricingBreakdown: signedPricing,
        unitMargin:
          signedLine.chargedUnits > 0
            ? roundMoney(
                signedLine.lineAmount / signedLine.chargedUnits -
                  signedLine.wacPerPack,
              )
            : 0,
        stockUnitsSnapshot: signedLine.stockUnitsSnapshot,
        stagedItemId: signedLine.stagedItemId,
      };
    }

    const alreadyReservedUnits = item.recipeId
      ? (reservedUnitsByRecipe.get(item.recipeId) ?? 0)
      : 0;
    const alreadyReservedCartons = item.recipeId
      ? (reservedCartonsByRecipe.get(item.recipeId) ?? 0)
      : 0;
    const remainingAvailableUnits = Math.max(
      0,
      totalAvailableUnits - alreadyReservedUnits,
    );
    const requestedCartons =
      item.unitType === "carton"
        ? item.numberOfCartons + manualDiscountCartons + discountFreeCartons
        : 0;
    const remainingAvailableCartons = Math.max(
      0,
      availability.sellableCompleteCartons - alreadyReservedCartons,
    );

    if (
      input.stockPolicy === "strict" &&
      item.unitType === "carton" &&
      requestedCartons > remainingAvailableCartons
    ) {
      throw new Error(
        `Not enough complete cartons for "${item.pack}". ` +
          `Available: ${remainingAvailableCartons} cartons.`,
      );
    }

    if (
      input.stockPolicy === "strict" &&
      lineResolution.totalDispatchedUnits > remainingAvailableUnits
    ) {
      throw new Error(
        `Not enough stock for "${item.pack}". ` +
          `Available: ${Math.floor(remainingAvailableUnits / containersPerCarton)} cartons & ` +
          `${remainingAvailableUnits % containersPerCarton} units.`,
      );
    }

    const deductedUnits = Math.min(
      remainingAvailableUnits,
      lineResolution.totalDispatchedUnits,
    );
    const deficitUnits = lineResolution.totalDispatchedUnits - deductedUnits;
    lineResolution = {
      ...lineResolution,
      stockRecordExists,
      liveAvailableUnits: remainingAvailableUnits,
      deductedUnits,
      deficitUnits,
    };

    if (item.recipeId) {
      reservedUnitsByRecipe.set(
        item.recipeId,
        alreadyReservedUnits + deductedUnits,
      );
      if (item.unitType === "carton") {
        reservedCartonsByRecipe.set(
          item.recipeId,
          alreadyReservedCartons + requestedCartons,
        );
      }
    }

    totalAmount += lineResolution.lineAmount;
    totalWeightKg += lineResolution.lineWeightKg;
    lineResolutions.push(lineResolution);
  }

  const invoiceDiscount = roundMoney(Number(data.invoiceDiscount ?? 0));
  if (invoiceDiscount > totalAmount) {
    throw new Error(
      `Discount (${invoiceDiscount.toFixed(2)}) cannot exceed items total (${totalAmount.toFixed(2)}).`,
    );
  }
  const netInvoiceAmount = roundMoney(
    Math.max(0, totalAmount - invoiceDiscount),
  );
  // Distributor freight stays out of the total and is paid by the Transport payment below.
  const { invoiceTotal: totalPayable, freightPaid } = invoiceFreightTotals({
    netAmount: netInvoiceAmount,
    freight: Number(data.expenses ?? 0),
    freightDeducted,
  });
  if (freightPaid > totalPayable) {
    throw new Error(
      `Freight (${freightPaid.toFixed(2)}) cannot be more than the invoice total (${totalPayable.toFixed(2)}).`,
    );
  }

  const settlementPreview = calculateSettlement(
    totalPayable,
    [
      // Every payment, freight included, waits for approval when the invoice posts.
      ...(freightPaid > 0
        ? [{ amount: freightPaid, method: "expense_offset" as const, status: "pending" as const }]
        : []),
      ...data.payments.map((payment) => ({
        amount: payment.amount,
        method: payment.method,
        status: "pending" as const,
      })),
    ],
  );
  assertSettlementDueDate(settlementPreview, data.paymentDueDate);

  // ── Outstanding-limit and hold enforcement ────────────────────────────
  // Money handed over with the invoice (waiting for approval) is not credit; only the part to
  // be paid later counts against the customer's limit.
  if (
    settlementPreview.payLaterAmount > 0 &&
    input.creditPolicy === "block"
  ) {
    const customerRecord = await tx.query.customers.findFirst({
      where: eq(customers.id, customerId),
      columns: {
        outstandingAmount: true,
        creditLimit: true,
        creditHold: true,
        name: true,
      },
    });
    if (customerRecord) {
      if (customerRecord.creditHold) {
        throw new Error(
          `Customer "${customerRecord.name}" is on payment hold. New outstanding invoices are blocked.`,
        );
      }
      // Payments already handed over but still waiting for approval are not owed.
      const [waiting] = await tx
        .select({ total: sql<string>`coalesce(sum(${payments.amount}), 0)` })
        .from(payments)
        .where(and(eq(payments.customerId, customerId), eq(payments.status, "pending")));
      const currentOutstanding = Math.max(
        0,
        (Number(customerRecord.outstandingAmount) || 0) - Number(waiting?.total ?? 0),
      );
      const creditLimit = Number(customerRecord.creditLimit) || 0;
      if (
        creditLimit > 0 &&
        currentOutstanding + settlementPreview.payLaterAmount > creditLimit
      ) {
        throw new Error(
          `Outstanding limit exceeded for "${customerRecord.name}". ` +
            `Limit: PKR ${creditLimit.toFixed(2)}, Current outstanding: PKR ${currentOutstanding.toFixed(2)}, ` +
            `This invoice outstanding amount: PKR ${settlementPreview.payLaterAmount.toFixed(2)}.`,
        );
      }
    }
  }

  const invoiceNumber =
    input.source === "online"
      ? await allocateOnlineInvoiceNumber(tx)
      : input.publicInvoiceNumber;
  if (!invoiceNumber) {
    throw new Error("Offline public invoice number is required");
  }

  // ── Create invoice ────────────────────────────────────────────────────
  const [invoice] = await tx
    .insert(invoices)
    .values({
      customerId,
      invoiceNumber,
      source: input.source,
      paidAmount: "0.00",
      outstandingAmount: moneyString(totalPayable),
      paymentDueDate: data.paymentDueDate ?? null,
      paymentStatus: "unpaid",
      expenses: (data.expenses ?? 0).toString(),
      expensesDescription: data.expensesDescription,
      freightDeducted,
      invoiceDiscount: invoiceDiscount.toString(),
      invoiceDiscountDescription: data.invoiceDiscountDescription ?? null,
      amount: netInvoiceAmount.toString(),
      totalPrice: totalPayable.toString(),
      remarks: data.remarks,
      warehouseId: data.warehouseId,
      stockWarehouseId,
      performedById: userId,
      salesmanId: data.salesmanId || null,
      status: "saved",
      date: input.businessDate,
      orderId: data.orderId || null,
      orderBookerId,
      offlineSalesSlotId: input.offlineSalesSlotId ?? null,
    })
    .returning();

  // Distributor invoices get their P.V No and M.Bill No in the same transaction.
  await assignDistributorBillNumbers(tx, invoice.id);

  // ── Mark linked order as delivered ───────────────────────────────────
  if (data.orderId && orderBookerId) {
    const commissionBaseAmount =
      linkedOrderStatus === "delivered" && linkedOrderFulfilledAmount > 0
        ? linkedOrderFulfilledAmount
        : totalPayable;

    if (linkedOrderStatus !== "delivered") {
      await tx
        .update(orders)
        .set({
          status: "delivered",
          fulfilledAt: input.businessDate,
          fulfilledAmount: commissionBaseAmount.toString(),
          updatedAt: new Date(),
        })
        .where(eq(orders.id, data.orderId));
    }

    // Phase 6: nothing is earned on delivery. Lock the rate; payments earn it later.
    await lockOrderCommissionTerms(tx, {
      orderId: data.orderId,
      orderBookerId,
      deliveredAmount: commissionBaseAmount,
      policy: input.commissionPolicy === "suppress" ? "suppress" : "normal",
    });
  }

  // ── Create slip record ────────────────────────────────────────────────
  await tx.insert(slipRecords).values({
    id: createId(),
    slipNumber: invoiceNumber,
    invoiceId: invoice.id,
    customerId,
    salesmanId: data.salesmanId || null,
    invoiceAmount: moneyString(totalPayable),
    paidAmount: "0.00",
    outstandingAmount: moneyString(totalPayable),
    status: "open",
    issuedAt: input.businessDate,
  });

  // ── Timeline event ────────────────────────────────────────────────────
  await recordInvoiceTimelineEvent(
    {
      invoiceId: invoice.id,
      eventType: "created",
      title: `Invoice ${invoiceNumber} created`,
      description:
        `Total: PKR ${totalPayable.toFixed(2)}. ` +
        `Paid Amount: PKR ${settlementPreview.paidAmount.toFixed(2)}. ` +
        `Outstanding Amount: PKR ${settlementPreview.outstandingAmount.toFixed(2)}. ` +
        (invoiceDiscount > 0
          ? `Discount: PKR ${invoiceDiscount.toFixed(2)}. `
          : "") +
        (data.paymentDueDate
          ? `Payment Due Date: ${data.paymentDueDate.toISOString()}.`
          : ""),
      metadata: {
        invoiceNumber,
        totalPrice: totalPayable,
        invoiceDiscount,
        paidAmount: settlementPreview.paidAmount,
        pendingAmount: settlementPreview.pendingAmount,
        outstandingAmount: settlementPreview.outstandingAmount,
        paymentDueDate: data.paymentDueDate?.toISOString() ?? null,
        warehouseId: data.warehouseId,
        stockWarehouseId,
        customerId,
        source: input.source,
      },
      actorId: userId,
      eventDate: input.businessDate,
    },
    tx,
  );

  // ── Insert line items + deduct stock (single loop, uses cached resolutions) ──
  for (const r of lineResolutions) {
    if (!r.item.recipeId) continue;

    const hasCartons =
      (r.stock as any).recipe?.cartonPackagingId != null &&
      (r.stock as any).recipe?.containersPerCarton != null &&
      (r.stock as any).recipe?.containersPerCarton > 0;

    if (r.stockRecordExists) {
      await dispatchInvoiceCartons(tx, {
        warehouseId: stockWarehouseId, recipeId: r.item.recipeId,
        invoiceId: invoice.id, userId, units: r.deductedUnits,
        containersPerCarton: hasCartons ? r.containersPerCarton : 0, unitType: r.item.unitType,
        strict: input.stockPolicy === "strict",
      });
    }

    const debitedValue = r.stockRecordExists
      ? await adjustCartonStock(tx, { warehouseId: stockWarehouseId, recipeId: r.item.recipeId },
          -r.deductedUnits, userId, invoice.id)
      : "0.00";
    // Online costs follow the recorded stock debit, including residual cents.
    // Signed offline costs remain the immutable historical snapshot.
    if (input.source === "online") {
      r.cogsTotal = Number(debitedValue);
      r.cogsPerUnit = r.totalDispatchedUnits > 0 ? r.cogsTotal / r.totalDispatchedUnits : 0;
      r.unitMargin = roundMoney((r.chargedUnits > 0 ? r.lineAmount / r.chargedUnits : 0) - r.cogsPerUnit);
    }

    const [savedItem] = await tx
      .insert(invoiceItems)
      .values({
        id: createId(),
        invoiceId: invoice.id,
        recipeId: r.item.recipeId,
        pack: r.item.pack,
        numberOfCartons:
          r.item.unitType === "carton" ? r.item.numberOfCartons : 0,
        discountCartons: r.manualDiscountCartons,
        freeCartons: r.discountFreeCartons,
        quantity: r.item.unitType === "units" ? r.item.numberOfUnits : 0,
        packsPerCarton: r.containersPerCarton,
        actualPackSize: r.containersPerCarton,
        chargedUnits: r.chargedUnits,
        dispatchedUnits: r.totalDispatchedUnits,
        fillAmountSnapshot: r.fillAmountSnapshot.toFixed(3),
        fillUnitSnapshot: r.fillUnitSnapshot,
        perCartonPrice: r.pricingBreakdown.baseCartonRate.toString(),
        amount: r.pricingBreakdown.netAmount.toString(),
        hsnCode: r.item.hsnCode,
        retailPrice: r.item.retailPrice.toString(),
        margin: r.unitMargin.toString(),
        totalWeight: r.lineWeightKg.toFixed(3),
        tpPrice: r.tpPrice !== null ? r.tpPrice.toString() : null,
        marginPercent:
          r.marginPercent !== null ? r.marginPercent.toString() : null,
        isPriceOverride: r.item.isPriceOverride,
        discountRuleId: r.discountRuleId,
        costOfGoodsSold: r.cogsTotal.toFixed(2),
        costOfGoodsSoldPerUnit: r.cogsPerUnit.toFixed(4),
      })
      .returning({ id: invoiceItems.id });
    if (!savedItem) throw new Error("Invoice item could not be saved");

    if (input.stockPolicy === "offline_reconcile" && r.deficitUnits > 0) {
      await tx.insert(stockReconciliationIssues).values({
        id: createId(),
        invoiceId: invoice.id,
        invoiceItemId: savedItem.id,
        recipeId: r.item.recipeId,
        warehouseId: stockWarehouseId,
        requestedUnits: r.totalDispatchedUnits,
        availableUnits: r.liveAvailableUnits,
        deficitUnits: r.deficitUnits,
        snapshotStockUnits: r.stockUnitsSnapshot,
        liveStockUnits: r.liveAvailableUnits,
      });
    }

    // ── Log pricing decision to audit trail ────────────────────────────
    if (r.productId) {
      await tx.insert(priceChangeLog).values({
        id: createId(),
        productId: r.productId,
        customerId: customerId,
        oldPrice: r.sourceBaseCartonRate.toString(),
        newPrice: r.pricingBreakdown.baseCartonRate.toString(),
        changedById: userId,
        source: "invoice_calculation",
        invoiceId: invoice.id,
        metadata: {
          discountRuleId: r.discountRuleId,
          freeCartons: r.discountFreeCartons,
          manualFreeCartons: r.manualDiscountCartons,
          appliedMarginPercent: r.marginPercent,
          grossAmount: r.pricingBreakdown.grossAmount,
          marginDeduction: r.pricingBreakdown.marginDeduction,
          schemeDeduction: r.pricingBreakdown.schemeDeduction,
          netAmount: r.pricingBreakdown.netAmount,
          effectiveCartonRate: r.pricingBreakdown.effectiveCartonRate,
          preserveStoredDistributorRate: Boolean(
            r.item.preserveStoredDistributorRate,
          ),
          isPriceOverride: r.item.isPriceOverride,
        },
      });
    }
  }

  // ── Update customer ledger ────────────────────────────────────────────
  await tx
    .update(customers)
    .set({
      totalSale: sql`${customers.totalSale} + ${netInvoiceAmount}`,
      outstandingAmount: sql`${customers.outstandingAmount} + ${totalPayable}`,
      weightSaleKg: sql`${customers.weightSaleKg} + ${totalWeightKg}`,
      expenses: sql`${customers.expenses} + ${data.expenses ?? 0}`,
    })
    .where(eq(customers.id, customerId));

  const freightPayments =
    freightPaid > 0
      ? [
          {
            method: "expense_offset" as const,
            amount: freightPaid,
            paymentDate: input.businessDate,
            expenseType: FREIGHT_EXPENSE_TYPE,
            sourceRecordId: freightPaymentSourceId(invoice.id),
            notes: data.expensesDescription?.trim()
              ? `Freight paid to transporter by distributor · ${data.expensesDescription.trim()}`
              : "Freight paid to transporter by distributor",
          },
        ]
      : [];

  await createInitialPayments(tx, {
    invoiceId: invoice.id,
    actorId: userId,
    source: input.source === "online" ? "invoice_creation" : "offline_import",
    payments: [...freightPayments, ...(data.payments as any[])],
  });

  const postedInvoice = await tx.query.invoices.findFirst({
    where: eq(invoices.id, invoice.id),
  });
  if (!postedInvoice) throw new Error("Posted invoice could not be loaded");
  return postedInvoice;
}
