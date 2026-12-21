import type { MetricId } from "../metric-definitions";
import type { AppPage, WorkspaceLocation, WorkspaceView } from "./types";

export const pageMeta: Record<AppPage, { label: string; title: string; description: string }> = {
  home: { label: "Обзор", title: "Результаты сети", description: "Основные показатели за период и направления для проверки." },
  sales: { label: "Продажи", title: "Продажи", description: "Выручка, покупательская активность и сравнение с прошлым годом." },
  stores: { label: "Магазины", title: "Магазины", description: "Сравните результаты точек и найдите потери, требующие внимания." },
  stock: { label: "Товары", title: "Товары и запасы", description: "Проверьте остатки, потребность в закупке и ассортимент." },
  finance: { label: "Финансы", title: "Финансы", description: "Деньги, доходность продаж и плановые платежи — отдельно, без смешения показателей." },
  marketing: { label: "Маркетинг", title: "Результаты акций", description: "Сравните продажи, скидки, магазины и товары в акциях." },
  admin: { label: "Настройки", title: "Настройки", description: "Параметры расчетов и обновление данных. Диагностика открывается отдельно." }
};

export const workspaceViews: Record<AppPage, readonly WorkspaceView[]> = {
  home: [{ key: "summary", label: "Сводка" }, { key: "rules", label: "Правила контроля" }],
  sales: [{ key: "summary", label: "Динамика" }, { key: "products", label: "Товары" }, { key: "activity", label: "Время покупок" }, { key: "comparison", label: "Сравнение годов" }, { key: "plan", label: "План продаж" }],
  stores: [{ key: "performance", label: "Результаты магазинов" }, { key: "losses", label: "Списания и недостачи" }, { key: "lost-sales", label: "Упущенные продажи" }, { key: "productivity", label: "Дополнительные показатели" }],
  stock: [{ key: "inventory", label: "Остатки" }, { key: "turnover", label: "Оборачиваемость" }, { key: "purchasing", label: "К закупке" }, { key: "assortment", label: "Ассортимент" }, { key: "store-stock", label: "По магазинам" }],
  finance: [{ key: "money", label: "Деньги" }, { key: "cash", label: "Кассовые операции" }, { key: "cards", label: "Оплата картой" }, { key: "profit", label: "Доходность" }, { key: "payments", label: "Плановые платежи" }, { key: "suppliers", label: "Поставщики" }, { key: "projects", label: "Развитие" }],
  marketing: [{ key: "summary", label: "Сводка" }, { key: "promotions", label: "Акции" }, { key: "stores", label: "Магазины" }, { key: "items", label: "Товары" }, { key: "compensations", label: "Компенсации" }],
  admin: [{ key: "settings", label: "Параметры расчетов" }, { key: "sync", label: "Обновление данных" }, { key: "diagnostics", label: "Диагностика" }]
};

export const dateIndependentViews: Record<string, true> = {
  "home:rules": true, "sales:plan": true, "stores:productivity": true,
  "finance:payments": true, "finance:projects": true,
  "admin:settings": true, "admin:sync": true
};

export const unavailableHandbookMetrics: Record<string, readonly MetricId[]> = {
  "Деньги и полный денежный поток (§§3–5)": [
    "money.bank", "money.acquiring-transit", "money.obligations-30", "money.reserve",
    "money.free", "money.payment-coverage", "money.calendar-gap", "cash.profit-quality"
  ],
  "Полный результат точки и P&L (§§6–7)": [
    "store.revenue-m2", "store.payroll-share", "store.rent-share", "store.profit-shift",
    "store.contribution", "store.contribution-margin", "pnl.breakeven-revenue",
    "pnl.safety-margin", "pnl.store-status", "pnl.loss-months", "pnl.net-profit"
  ],
  "Долг, развитие и выплаты (§8)": [
    "pnl.ebitda-12m", "debt.balance", "debt.leverage", "reinvest.fcf-6m",
    "reinvest.limit", "reinvest.opening-cost", "reinvest.payback", "reinvest.openings",
    "reinvest.owner-payout"
  ]
};

export function readWorkspaceLocation(): WorkspaceLocation {
  const [pageKey, viewKey] = window.location.hash.slice(1).split("/");
  const page: AppPage = Object.hasOwn(pageMeta, pageKey) ? pageKey as AppPage : "home";
  const view = workspaceViews[page].find((candidate) => candidate.key === viewKey)?.key ?? workspaceViews[page][0].key;
  return { page, view };
}

export function WorkspaceNavigation({ views, selected, onSelect, label, className = "workspace-tabs" }: {
  views: readonly WorkspaceView[];
  selected: string;
  onSelect: (view: string) => void;
  label: string;
  className?: string;
}) {
  return <nav className={className} aria-label={label}>
    {views.map((view) => <button key={view.key} type="button" aria-current={selected === view.key ? "page" : undefined} onClick={() => onSelect(view.key)}>{view.label}</button>)}
  </nav>;
}
