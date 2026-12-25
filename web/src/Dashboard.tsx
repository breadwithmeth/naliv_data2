import { ArrowLeftRight, BarChart3, Boxes, ChevronDown, Database, LayoutDashboard, LogOut, Megaphone, Receipt, Search, ShieldCheck, Store, Table2 } from "lucide-react";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "./api";
import type { Overview, User } from "./api";
import { formatStorageBytes, formatCompact, formatDateTime, formatNumber } from "./format";
import type { LoadState, AppPage, WorkspaceLocation, DateRangeValue } from "./dashboard/types";
import { pageMeta, workspaceViews, dateIndependentViews, readWorkspaceLocation, WorkspaceNavigation } from "./dashboard/workspace";
import { HandbookDifferences } from "./dashboard/HandbookDifferences";
import { NavButton } from "./dashboard/NavButton";
import { DataCatalogOverview } from "./dashboard/DataCatalogOverview";
import { currentMonthRange } from "./dashboard/shared";
import { ReportFilterBar } from "./dashboard/ReportFilterBar";
import { MetricCard } from "./dashboard/MetricCard";
import { FullScreenState } from "./dashboard/FullScreenState";
import {
  DecisionCenter, FinanceWorkspace, ManagementDashboard, ManagementSettingsPanel, MarketingCompensation,
  MarketingReports, OwnerHome, SalesWorkspace, StockWorkspace, StoresWorkspace, SyncPanel, TableDetail
} from "./dashboard/lazyPages";

export default function Dashboard({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [location, setLocation] = useState<WorkspaceLocation>(readWorkspaceLocation);
  const [selectedViews, setSelectedViews] = useState<Record<AppPage, string>>(() => ({
    home: "summary", sales: "summary", stores: "performance", stock: "inventory",
    finance: "money", marketing: "summary", admin: "settings", [location.page]: location.view
  }));
  const [dateRange, setDateRange] = useState<DateRangeValue>(currentMonthRange);
  const [overviewState, setOverviewState] = useState<LoadState<Overview>>({ status: "idle" });
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [overviewRevision, setOverviewRevision] = useState(0);
  const [tableNotice, setTableNotice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const currentPage: AppPage = user.role === "marketing" ? "marketing" : location.page;
  const currentView = currentPage === location.page ? location.view : selectedViews[currentPage];
  // These reports keep the period, and the explanation of their figures, inside their own form.
  const ownForm = (currentPage === "stock" && currentView === "turnover") || (currentPage === "marketing" && currentView === "compensations");
  const showPeriod = !dateIndependentViews[`${currentPage}:${currentView}`] && !ownForm;
  const overview = overviewState.data;
  const filteredTables = useMemo(() => {
    const tables = overview?.tables ?? [];
    const term = search.trim().toLowerCase();
    return term ? tables.filter((table) => table.name.toLowerCase().includes(term)) : tables;
  }, [overview?.tables, search]);
  const handleTableRemoved = useCallback(() => {
    setSelectedTable(null);
    setTableNotice("Таблица больше недоступна.");
    setOverviewRevision((revision) => revision + 1);
  }, []);
  const selectTable = (tableName: string) => {
    setTableNotice(null);
    setSelectedTable(tableName);
  };

  const navigate = (page: AppPage, view = selectedViews[page]) => {
    if (user.role === "marketing" && page !== "marketing") return;
    setLocation({ page, view });
    setSelectedViews((previous) => ({ ...previous, [page]: view }));
    const hash = `#${page}/${view}`;
    if (window.location.hash !== hash) window.location.hash = hash;
  };

  useEffect(() => {
    const restoreLocation = () => {
      const next = readWorkspaceLocation();
      if (user.role === "marketing" && next.page !== "marketing") return;
      setLocation(next);
      setSelectedViews((previous) => ({ ...previous, [next.page]: next.view }));
    };
    window.addEventListener("hashchange", restoreLocation);
    return () => window.removeEventListener("hashchange", restoreLocation);
  }, [user.role]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
    pageHeading.current?.focus({ preventScroll: true });
  }, [currentPage, currentView]);

  useEffect(() => {
    if (user.role !== "admin" || currentPage !== "admin" || currentView !== "diagnostics") return;
    const controller = new AbortController();
    setOverviewState((previous) => ({ status: "loading", data: previous.data }));
    api.overview(controller.signal).then((data) => {
      if (!controller.signal.aborted) {
        setOverviewState({ status: "success", data });
        setSelectedTable((previous) => previous && data.tables.some((table) => table.name === previous) ? previous : null);
      }
    }).catch((caught) => {
      if (!controller.signal.aborted) setOverviewState((previous) => ({
        status: "error", data: previous.data,
        error: caught instanceof Error ? caught.message : "Не удалось загрузить диагностику"
      }));
    });
    return () => controller.abort();
  }, [currentPage, currentView, user.role, overviewRevision]);

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand-mark small"><BarChart3 size={20} /></div>
          <div><strong>Naliv</strong><span>Аналитика сети</span></div>
        </div>
        <nav className="page-nav" aria-label="Основные разделы">
          {user.role === "admin" ? <>
            <NavButton page="home" currentPage={currentPage} icon={<LayoutDashboard size={18} />} onSelect={navigate} />
            <NavButton page="sales" currentPage={currentPage} icon={<Receipt size={18} />} onSelect={navigate} />
            <NavButton page="stores" currentPage={currentPage} icon={<Store size={18} />} onSelect={navigate} />
            <NavButton page="stock" currentPage={currentPage} icon={<Boxes size={18} />} onSelect={navigate} />
            <NavButton page="finance" currentPage={currentPage} icon={<ArrowLeftRight size={18} />} onSelect={navigate} />
          </> : null}
          <NavButton page="marketing" currentPage={currentPage} icon={<Megaphone size={18} />} onSelect={navigate} />
        </nav>
        {user.role === "admin" ? <div className="sidebar-footer">
          <NavButton page="admin" currentPage={currentPage} icon={<ShieldCheck size={18} />} onSelect={navigate} />
        </div> : null}
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div>
            <h1 ref={pageHeading} tabIndex={-1}>{pageMeta[currentPage].title}</h1>
            <p className="page-description">{pageMeta[currentPage].description}</p>
          </div>
          <details className="account-menu">
            <summary><ShieldCheck size={16} /><span>Профиль</span><ChevronDown size={15} /></summary>
            <div className="account-menu-panel">
              <strong>{user.role === "admin" ? "Администратор" : "Маркетолог"}</strong>
              <span>{user.email}</span>
              <button type="button" onClick={onLogout}><LogOut size={16} />Выйти</button>
            </div>
          </details>
        </header>
        <WorkspaceNavigation views={workspaceViews[currentPage]} selected={currentView} onSelect={(view) => navigate(currentPage, view)} label={`Анализы: ${pageMeta[currentPage].label}`} />
        {showPeriod ? <div className="workspace-filter">
          <ReportFilterBar dateRange={dateRange} onDateRangeChange={setDateRange} />
        </div> : null}
        {!ownForm ? <HandbookDifferences /> : null}

        <div className="workspace-body">
          <Suspense fallback={<FullScreenState title="Загружаем раздел" compact />}>
          {currentPage === "home" ? (
            currentView === "rules" ? <DecisionCenter /> : <OwnerHome dateRange={dateRange} onNavigate={navigate} />
          ) : currentPage === "sales" ? (
            <SalesWorkspace dateRange={dateRange} view={currentView} />
          ) : currentPage === "stores" ? (
            <StoresWorkspace dateRange={dateRange} view={currentView} />
          ) : currentPage === "stock" ? (
            <StockWorkspace dateRange={dateRange} onDateRangeChange={setDateRange} view={currentView} />
          ) : currentPage === "finance" ? (
            <FinanceWorkspace dateRange={dateRange} view={currentView} />
          ) : currentPage === "marketing" ? (
            currentView === "compensations" ? <MarketingCompensation dateRange={dateRange} onDateRangeChange={setDateRange} /> : <MarketingReports dateRange={dateRange} view={currentView} />
          ) : currentView === "settings" ? <ManagementSettingsPanel /> : currentView === "sync" ? <SyncPanel /> : (
            <>
              <p className="context-note">Служебная диагностика для администратора. Эти сведения не входят в бизнес-отчеты.</p>
              <ManagementDashboard dateRange={dateRange} panel="sources" />
              {overviewState.status === "loading" ? <FullScreenState title="Загружаем диагностику" compact /> : null}
              {overviewState.status === "error" ? <div className="empty-state" role="alert">{overviewState.error}</div> : null}
              {overview ? <>
                <section className="metric-grid storage-metrics" aria-label="Диагностика хранилища">
                  <MetricCard icon={<Database size={18} />} metricId="admin.tables" label="Таблиц" value={formatNumber(overview.tableCount)} />
                  <MetricCard icon={<BarChart3 size={18} />} metricId="admin.rows" label="Строк, оценка" value={overview.estimatedRows === null ? "Нет оценки" : formatCompact(overview.estimatedRows)} />
                  <MetricCard icon={<Table2 size={18} />} metricId="admin.columns" label="Колонок" value={formatNumber(overview.columnCount)} />
                  <MetricCard icon={<Database size={18} />} metricId="admin.size" label="Схема аналитики" value={formatStorageBytes(overview.totalBytes)} />
                  <MetricCard icon={<Database size={18} />} metricId="admin.database-size" label="Вся база" value={formatStorageBytes(overview.storage.databaseBytes)} detail={<>Цель: не более 10 ГБ · {overview.storage.withinTarget ? "В пределах цели" : "Цель превышена"}</>} />
                </section>
                <p className="context-note" role="status">
                  {overview.storage.compactionActive ? "Идёт уплотнение базы. " : ""}
                  {overview.storage.layoutVersion === null ? "Версия хранилища неизвестна: маркер компактной схемы отсутствует." : `Версия хранилища: ${overview.storage.layoutVersion}.`}
                  {" "}Размер не подтверждает полноту источников; доступность отчётов зависит от проверенного покрытия источников.
                </p>
                <DataCatalogOverview overview={overview} onSelectTable={selectTable} />
                <details className="report-disclosure">
                  <summary>Выбрать таблицу для проверки</summary>
                  <div className="search-box"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Найти таблицу" aria-label="Найти таблицу" /></div>
                  <nav className="table-nav" aria-label="Диагностические таблицы">
                    {filteredTables.map((table) => <button type="button" key={table.name} className={selectedTable === table.name ? "active" : ""} onClick={() => selectTable(table.name)}><Table2 size={15} /><span>{table.name}</span><small>{formatStorageBytes(table.totalBytes)}</small></button>)}
                  </nav>
                </details>
                <details className="report-disclosure">
                  <summary>Объем хранения</summary>
                  <dl className="storage-breakdown">
                    <div><dt>Данные схемы (heap)</dt><dd>{formatStorageBytes(overview.storage.sourceHeapBytes)}</dd></div>
                    <div><dt>Индексы схемы</dt><dd>{formatStorageBytes(overview.storage.sourceIndexBytes)}</dd></div>
                    <div><dt>TOAST схемы</dt><dd>{formatStorageBytes(overview.storage.sourceToastBytes)}</dd></div>
                    <div><dt>Прочее в базе</dt><dd>{formatStorageBytes(overview.storage.otherBytes)}</dd></div>
                  </dl>
                  <p className="context-note">Вся база: {formatNumber(overview.storage.databaseBytes)} байт. Цель: {formatNumber(overview.storage.targetBytes)} байт (10 ГБ, десятичные). Измерено: {formatDateTime(overview.storage.measuredAtUtc)}. TOAST включает собственные индексы и не считается повторно. pg_wal, резервные копии и свободное место выделенного тома в размер базы не входят.</p>
                  <div className="chart-wrap">
                    <ResponsiveContainer width="100%" height={260}>
                      <BarChart data={overview.largestTables}>
                        <CartesianGrid vertical={false} strokeDasharray="3 3" />
                        <XAxis dataKey="name" tick={{ fontSize: 11 }} interval={0} angle={-20} textAnchor="end" height={82} />
                        <YAxis tickFormatter={formatStorageBytes} width={72} />
                        <Tooltip formatter={(value) => formatStorageBytes(Number(value))} labelStyle={{ color: "#172033" }} />
                        <Bar dataKey="totalBytes" fill="#2864d8" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <p className="context-note">Ось X — 12 крупнейших таблиц/представлений схемы {overview.schema}, отсортированных по занятому объёму. Ось Y — pg_total_relation_size в байтах: таблица, индексы и TOAST. Подписи округлены в десятичных единицах: 1 КБ = 1000 байт, 1 МБ = 1 000 000 байт, 1 ГБ = 1 000 000 000 байт; цель всей базы проверяется по исходным байтам. Это размер хранения, не выручка или число строк. Оценка строк берётся из неотрицательного pg_class.reltuples, при его отсутствии — только из положительного n_live_tup. Без пригодной статистики показано «Нет оценки», не ноль.</p>
                </details>
                {tableNotice ? <p className="context-note" role="status">{tableNotice}</p> : null}
                {selectedTable ? <TableDetail key={selectedTable} tableName={selectedTable} onTableRemoved={handleTableRemoved} /> : null}
              </> : null}
            </>
          )}
          </Suspense>
        </div>
      </section>
    </main>
  );
}
