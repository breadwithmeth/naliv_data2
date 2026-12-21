import { prisma } from "../prisma.js";
import { ensureManagementSettingsReadable } from "./management-settings.js";
import type { ManagementMetricParams } from "./management.js";
import { qualifiedTable, displayStoreName } from "./store-performance/helpers.js";
import { queryStorePerformanceRows } from "./store-performance/query.js";


/**
 * Store metrics that can be calculated from the sources already present in 1C.
 * All windows are half-open. Stock is valued at the same as-of cost at both
 * boundaries, so movement reflects quantity changes rather than cost revaluation.
 */
export async function getStorePerformanceMetrics(params: ManagementMetricParams) {
  const reports = qualifiedTable("document_otchet_o_roznichnyh_prodazhah");
  const saleLines = qualifiedTable("document_otchet_o_roznichnyh_prodazhah_tovary");
  const returnLines = qualifiedTable(
    "document_otchet_o_roznichnyh_prodazhah_vozvraschennye_tovary"
  );
  const balances = qualifiedTable("accumulation_register_tovary_na_skladah_balance");
  const warehouses = qualifiedTable("catalog_sklady");
  const stores = qualifiedTable("catalog_magaziny");

  const asOf = params.to ?? new Date();
  const from = params.from ?? new Date(asOf.getTime() - 28 * 86_400_000);
  await ensureManagementSettingsReadable();
  const analysisDays = Math.max(
    1,
    Math.ceil((asOf.getTime() - from.getTime()) / 86_400_000)
  );

  const rows = await queryStorePerformanceRows({ reports, saleLines, returnLines, balances, warehouses, stores, asOf, from });

  const storesResult = rows.map((row) => {
    const revenue = Number(row.revenue ?? 0);
    const cost = Number(row.cost ?? 0);
    const writeoffs = Number(row.writeoffs ?? 0);
    const surpluses = Number(row.surpluses ?? 0);
    const losses = writeoffs - surpluses;
    const grossProfitAfterLoss = revenue - cost - losses;
    const closingStockCost = Number(row.closing_stock_cost ?? 0);
    const openingStockCost =
      row.opening_stock_cost === null ? null : Number(row.opening_stock_cost);
    const averageStockCost =
      row.average_stock_cost === null ? null : Number(row.average_stock_cost);
    const stockSnapshotCoveragePct = Math.min(
      100,
      (Number(row.stock_snapshot_days) / analysisDays) * 100
    );
    const frozenSnapshotCoveragePct = Math.min(
      100,
      (Number(row.frozen_snapshot_days) / 28) * 100
    );
    const cogs28d = Number(row.cogs_28d ?? 0);
    const frozenStockCost =
      row.frozen_stock_cost === null ? null : Number(row.frozen_stock_cost);

    return {
      storeKey: row.store_key,
      storeName: displayStoreName(row.store_name, row.store_key),
      active: row.active,
      revenue,
      cost,
      unvaluedRevenue: Number(row.unvalued_revenue ?? 0),
      costCoveragePct:
        revenue !== 0
          ? Math.max(0, ((Math.abs(revenue) - Number(row.unvalued_revenue ?? 0)) / Math.abs(revenue)) * 100)
          : 100,
      writeoffs,
      surpluses,
      losses,
      grossProfitAfterLoss,
      marginAfterLossPct: revenue > 0 ? (grossProfitAfterLoss / revenue) * 100 : null,
      closingStockCost,
      openingStockCost,
      stockMovement: openingStockCost === null ? null : closingStockCost - openingStockCost,
      closingUnvaluedQty: Number(row.closing_unvalued_qty ?? 0),
      stockCostCoveragePct: Number(row.stock_cost_coverage_pct ?? 100),
      daysOfStock: cogs28d > 0 ? (closingStockCost / cogs28d) * 28 : null,
      frozenStockCost,
      frozenStockPct:
        frozenStockCost !== null && closingStockCost > 0
          ? (frozenStockCost / closingStockCost) * 100
          : null,
      averageStockCost,
      stockSnapshotCoveragePct,
      frozenSnapshotCoveragePct,
      gmroi:
        stockSnapshotCoveragePct >= 90
          && averageStockCost !== null
          && averageStockCost > 0
          ? (grossProfitAfterLoss * (365 / analysisDays)) / averageStockCost
          : null,
      closingSnapshotAt: row.closing_snapshot_at?.toISOString() ?? null,
      openingSnapshotAt: row.opening_snapshot_at?.toISOString() ?? null
    };
  });

  const activeStores = storesResult.filter((store) => store.active);
  const summaryBase = activeStores.reduce(
    (acc, store) => {
      acc.revenue += store.revenue;
      acc.cost += store.cost;
      acc.losses += store.losses;
      acc.grossProfitAfterLoss += store.grossProfitAfterLoss;
      acc.closingStockCost += store.closingStockCost;
      if (store.frozenStockCost !== null) {
        acc.frozenStockCost += store.frozenStockCost;
      }
      if (store.averageStockCost !== null) {
        acc.averageStockCost += store.averageStockCost;
      }
      acc.unvaluedRevenue += store.unvaluedRevenue;
      acc.closingUnvaluedQty += store.closingUnvaluedQty;
      if (store.openingStockCost !== null) {
        acc.openingStockCost += store.openingStockCost;
        acc.storesWithOpening += 1;
      }
      return acc;
    },
    {
      revenue: 0,
      cost: 0,
      losses: 0,
      grossProfitAfterLoss: 0,
      closingStockCost: 0,
      openingStockCost: 0,
      frozenStockCost: 0,
      averageStockCost: 0,
      unvaluedRevenue: 0,
      closingUnvaluedQty: 0,
      storesWithOpening: 0
    }
  );
  const stockMetricStores = activeStores.filter(
    (store) =>
      Math.abs(store.revenue) > 0
      || store.closingStockCost > 0
      || store.averageStockCost !== null
  );
  const frozenMetricStores = activeStores.filter(
    (store) => store.closingStockCost > 0
  );
  const stockSnapshotCoveragePct =
    stockMetricStores.length > 0
      ? Math.min(
          ...stockMetricStores.map((store) => store.stockSnapshotCoveragePct)
        )
      : 100;
  const frozenSnapshotCoveragePct =
    frozenMetricStores.length > 0
      ? Math.min(
          ...frozenMetricStores.map((store) => store.frozenSnapshotCoveragePct)
        )
      : 100;
  const averageNetworkStock =
    stockSnapshotCoveragePct >= 90
      && stockMetricStores.length > 0
      && stockMetricStores.every((store) => store.averageStockCost !== null)
      ? stockMetricStores.reduce(
          (sum, store) => sum + Number(store.averageStockCost),
          0
        )
      : null;
  const gmroiProfit = stockMetricStores.reduce(
    (sum, store) => sum + store.grossProfitAfterLoss,
    0
  );
  const frozenStockCost =
    frozenSnapshotCoveragePct >= 90
      && frozenMetricStores.every((store) => store.frozenStockCost !== null)
      ? frozenMetricStores.reduce(
          (sum, store) => sum + Number(store.frozenStockCost),
          0
        )
      : null;

  return {
    summary: {
      activeStoreCount: activeStores.length,
      revenue: summaryBase.revenue,
      cost: summaryBase.cost,
      losses: summaryBase.losses,
      grossProfitAfterLoss: summaryBase.grossProfitAfterLoss,
      marginAfterLossPct:
        summaryBase.revenue > 0
          ? (summaryBase.grossProfitAfterLoss / summaryBase.revenue) * 100
          : null,
      closingStockCost: summaryBase.closingStockCost,
      stockMovement:
        summaryBase.storesWithOpening === activeStores.length && activeStores.length > 0
          ? summaryBase.closingStockCost - summaryBase.openingStockCost
          : null,
      frozenStockCost,
      frozenStockPct:
        frozenStockCost !== null && summaryBase.closingStockCost > 0
          ? (frozenStockCost / summaryBase.closingStockCost) * 100
          : null,
      frozenSnapshotCoveragePct,
      stockSnapshotCoveragePct,
      gmroi:
        averageNetworkStock !== null && averageNetworkStock > 0
          ? (gmroiProfit * (365 / analysisDays)) / averageNetworkStock
          : null,
      unvaluedRevenue: summaryBase.unvaluedRevenue,
      closingUnvaluedQty: summaryBase.closingUnvaluedQty,
      openingCoveragePct:
        activeStores.length > 0 ? (summaryBase.storesWithOpening / activeStores.length) * 100 : 100
    },
    stores: storesResult.slice(0, params.limit),
    methodology: {
      analysisDays,
      stockDaysWindow: 28,
      frozenStockTargetDays: 30,
      activeStoreWindowDays: 90,
      frozenStockStatus:
        frozenSnapshotCoveragePct >= 90 ? ("ready" as const) : ("partial" as const),
      frozenStockLimitation:
        "Скорость учитывает только дни с положительным дневным остатком. Значение публикуется при покрытии окна снимками не ниже 90%.",
      lossSources:
        "Списания и недостачи ревизий минус оприходования и излишки ревизий."
    }
  };
}
