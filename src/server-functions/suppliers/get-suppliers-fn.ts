import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { requireSuppliersViewMiddleware } from "@/lib/middlewares";

export const getSuppliersFn = createServerFn()
  .middleware([requireSuppliersViewMiddleware])
  .handler(async () => {
    const suppliersData = await db.query.suppliers.findMany({
      orderBy: (suppliers, { desc }) => [desc(suppliers.createdAt)],
      with: {
        purchases: {
          with: {
            chemical: { columns: { id: true, name: true } },
            packagingMaterial: { columns: { id: true, name: true } },
          },
        },
        payments: true,
      },
    });

    return suppliersData.map((supplier) => {
      const active = supplier.purchases.filter((purchase) => !purchase.voidedAt);
      const totalPurchases = active.reduce(
        (acc, p) => acc + parseFloat(p.cost),
        0,
      );
      const totalPayments = active.reduce(
        (acc, p) => acc + parseFloat(p.paidAmount || "0"),
        0,
      );
      const totalReturned = active.reduce(
        (acc, p) => acc + parseFloat(p.returnedAmount || "0"),
        0,
      );
      // What we owe: purchases less payments less debit notes.
      const balance = totalPurchases - totalPayments - totalReturned;

      // Raw materials this supplier has supplied, so the list can be searched by material.
      const materialMap = new Map<
        string,
        {
          id: string;
          name: string;
          type: "chemical" | "packaging";
          purchaseCount: number;
          lastPurchaseDate: Date;
        }
      >();
      for (const p of active) {
        const material = p.chemical ?? p.packagingMaterial;
        if (!material) continue;
        const type = p.chemical ? "chemical" : "packaging";
        const key = `${type}:${material.id}`;
        const existing = materialMap.get(key);
        if (existing) {
          existing.purchaseCount += 1;
          if (p.purchaseDate > existing.lastPurchaseDate) {
            existing.lastPurchaseDate = p.purchaseDate;
          }
        } else {
          materialMap.set(key, {
            id: material.id,
            name: material.name,
            type,
            purchaseCount: 1,
            lastPurchaseDate: p.purchaseDate,
          });
        }
      }
      const materials = [...materialMap.values()].sort((a, b) =>
        a.name.localeCompare(b.name),
      );

      return {
        ...supplier,
        totalPurchases,
        totalPayments,
        totalReturned,
        balance,
        materials,
      };
    });
  });
