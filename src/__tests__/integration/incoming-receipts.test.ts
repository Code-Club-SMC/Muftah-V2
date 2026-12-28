import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { chemicals, purchaseRecords, suppliers, user, wallets, warehouses } from "@/db";
import { incomingReceipts, otherIncome, transactions } from "@/db/schemas/finance-schema";
import { loadItemByProducts } from "@/lib/inventory/by-products.server";
import { findOrCreateLot, lockMaterialStock, moveLotStock, type Tx } from "@/lib/inventory/material-lots.server";
import {
  approveIncomingReceipt,
  recordIncomingReceipt,
  rejectIncomingReceipt,
  withdrawIncomingReceipt,
} from "@/server-functions/finance/incoming-receipts.server";
import { withRollback } from "./with-rollback";

// 10 Soda drums bought, 350kg used: 3 empties earned. One sale of 2 empties for Rs 20 waits for approval.
async function seed(tx: Tx) {
  const id = randomUUID();
  const [actor] = await tx.insert(user).values({ id, name: "Clerk", email: `${id}@test.invalid` }).returning();
  const [manager] = await tx.insert(user).values({ id: `m-${id}`, name: "Manager", email: `m-${id}@test.invalid` }).returning();
  const [warehouse] = await tx.insert(warehouses).values({ name: id, address: "T", city: "T", state: "T", latitude: "0", longitude: "0", type: "factory_floor" }).returning();
  const [supplier] = await tx.insert(suppliers).values({ supplierName: id }).returning();
  const [chemical] = await tx.insert(chemicals).values({ name: id, unit: "kg", costPerUnit: "10" }).returning();
  const [wallet] = await tx.insert(wallets).values({ id, name: id, type: "cash", balance: "100" }).returning();
  const ref = { materialType: "chemical" as const, materialId: chemical.id };
  await lockMaterialStock(tx, [warehouse.id], [ref]);
  const lot = await findOrCreateLot(tx, ref, "10");
  await tx.insert(purchaseRecords).values({
    supplierId: supplier.id, warehouseId: warehouse.id, materialType: "chemical", chemicalId: chemical.id, lotId: lot.id,
    quantity: "1000", cost: "10000", unitCost: "10", byProductTracked: true, containerName: "Drum", containerSize: "100",
  });
  await moveLotStock(tx, { ref, lotId: lot.id, warehouseId: warehouse.id, delta: "1000", sourceType: "adjustment" });
  await moveLotStock(tx, { ref, lotId: lot.id, warehouseId: warehouse.id, delta: "-350", sourceType: "adjustment" });
  const [sale] = await tx.insert(otherIncome).values({
    incomeDate: new Date(), itemName: "Drum", chemicalId: chemical.id, containerName: "Drum", containerSize: "100",
    quantity: "2", unitPrice: "10", amount: "20", walletId: wallet.id, performedById: actor.id,
  }).returning();
  const receipt = await recordIncomingReceipt(tx, {
    kind: "by_product_sale", walletId: wallet.id, amount: "20", description: "By-product sale: Drum",
    referenceId: sale.id, recordedById: actor.id,
  });
  const balance = async () => (await tx.select().from(wallets).where(eq(wallets.id, wallet.id)))[0].balance;
  const saleRow = async () => (await tx.select().from(otherIncome).where(eq(otherIncome.id, sale.id)))[0];
  return { actor, manager, ref, sale, receipt, balance, saleRow, managerReview: { id: manager.id, isSuperAdmin: false } };
}

describe.skipIf(!process.env.TEST_DATABASE_URL)("money coming in outside invoices", () => {
  it("keeps a by-product sale out of the account until another person approves it", () => withRollback(async (tx) => {
    const f = await seed(tx);
    expect(await f.balance()).toBe("100.00");
    // The sold empties are set aside while it waits.
    expect(await loadItemByProducts(tx, f.ref)).toMatchObject([{ earned: 3, sold: 2, inHand: 1 }]);

    await expect(approveIncomingReceipt(tx, f.receipt.id, { id: f.actor.id, isSuperAdmin: false })).rejects.toThrow("recorded yourself");
    const approved = await approveIncomingReceipt(tx, f.receipt.id, f.managerReview);

    expect(await f.balance()).toBe("120.00");
    expect(approved).toMatchObject({ status: "approved", reviewedById: f.manager.id });
    expect((await f.saleRow()).transactionId).toBe(approved.transactionId);
    const [move] = await tx.select().from(transactions).where(eq(transactions.id, approved.transactionId!));
    expect([move.type, move.amount, move.source]).toEqual(["credit", "20.00", "By-Products"]);
    await expect(approveIncomingReceipt(tx, f.receipt.id, f.managerReview)).rejects.toThrow("no longer waiting");
  }));

  it("voids a rejected by-product sale and puts the empties back in hand", () => withRollback(async (tx) => {
    const f = await seed(tx);
    await expect(rejectIncomingReceipt(tx, f.receipt.id, f.managerReview, " x ")).rejects.toThrow("reason");

    await rejectIncomingReceipt(tx, f.receipt.id, f.managerReview, "Buyer never paid");

    expect(await f.balance()).toBe("100.00");
    expect((await f.saleRow()).voidReason).toBe("Rejected: Buyer never paid");
    expect(await loadItemByProducts(tx, f.ref)).toMatchObject([{ earned: 3, sold: 0, inHand: 3 }]);
  }));

  it("withdraws a waiting receipt when its record is voided first", () => withRollback(async (tx) => {
    const f = await seed(tx);
    const before = await withdrawIncomingReceipt(tx, "by_product_sale", f.sale.id, f.actor.id, "Sale voided");
    expect(before?.status).toBe("pending");
    const [row] = await tx.select().from(incomingReceipts).where(eq(incomingReceipts.id, f.receipt.id));
    expect(row.status).toBe("cancelled");
    expect(await f.balance()).toBe("100.00");
  }));
});
