// Daily totals of customer orders from 1C documents.
export type OrderDoc = { Date: string; Posted: boolean; DeletionMark: boolean; Магазин_Key: string; СуммаДокумента: number; Отменено: boolean;
  Еменю?: boolean; Налив_Вольт?: boolean; Налив_Яндекс?: boolean; Налив_chocofood?: boolean; Налив_ПризнакАгрегатор?: boolean };
export type OrderDay = { day: string; store: string; aggregator: boolean; orders: number; amount: number };

/** Posted orders that were not cancelled, by day, store and whether a delivery aggregator brought them. */
export function orderDaysOf(docs: readonly OrderDoc[]): OrderDay[] {
  const days = new Map<string, OrderDay>();
  for (const doc of docs) {
    if (!doc.Posted || doc.DeletionMark || doc.Отменено) continue;
    const aggregator = !!(doc.Еменю || doc.Налив_Вольт || doc.Налив_Яндекс || doc.Налив_chocofood || doc.Налив_ПризнакАгрегатор);
    const day = doc.Date.slice(0, 10), key = `${day}|${doc.Магазин_Key}|${aggregator}`;
    const at = days.get(key) ?? { day, store: doc.Магазин_Key, aggregator, orders: 0, amount: 0 };
    at.orders++; at.amount += doc.СуммаДокумента; days.set(key, at);
  }
  return [...days.values()];
}
