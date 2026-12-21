import ExcelJS from "exceljs";
import { once } from "node:events";
import { setImmediate } from "node:timers/promises";
import type { EventEmitter } from "node:events";
import type { Writable } from "node:stream";
import type { PresentationReport } from "./presentation-report-types.js";
import type { BlockKey, Group, SalesContext } from "./presentation-report-workbook/shared.js";
import { presentationNames, salesContext } from "./presentation-report-workbook/shared.js";
import { addSalesSheet, addShareSheet } from "./presentation-report-workbook/sales-sheets.js";
import { addResidualSheet, addSupplierSheet } from "./presentation-report-workbook/supplier-sheets.js";
import { addDeclines, addOverview, addTasks } from "./presentation-report-workbook/overview-sheets.js";
import { addMethodology, addQuality } from "./presentation-report-workbook/reference-sheets.js";
import { addAudits } from "./presentation-report-workbook/audit-sheets.js";

export async function writePresentationReportWorkbook(report: PresentationReport, output: Writable) {
  if (output.destroyed) throw new Error("Excel download was closed");
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: output, useStyles: true, useSharedStrings: true, zip: { zlib: { level: 9 } } });
  const archive = (workbook as ExcelJS.stream.xlsx.WorkbookWriter & { zip: EventEmitter & { abort(): void } }).zip;
  const canceled = new AbortController();
  const onError = (error: Error) => canceled.abort(error);
  const onClose = () => { if (!output.writableFinished) canceled.abort(new Error("Excel download was closed")); };
  output.once("error", onError);
  output.once("close", onClose);
  archive.once("error", onError);
  const interrupted = once(canceled.signal, "abort");
  const checkpoint = async (row: number) => {
    if (row % 256 !== 0) return;
    await setImmediate();
    if (canceled.signal.aborted) throw canceled.signal.reason;
    if (output.writableNeedDrain) await Promise.race([once(output, "drain"), interrupted]);
    if (canceled.signal.aborted) throw canceled.signal.reason;
  };
  try {
    workbook.creator = "Налив — аналитика";
    workbook.created = new Date(report.generatedAt);
    workbook.modified = workbook.created;
    const cities = new Set(report.params.city);
    const cityCaption = cities.size ? [...cities].join(", ") : "Все города";
    const contexts: Record<BlockKey, SalesContext> = { main: salesContext(report.main, cities), detail: salesContext(report.detail, cities) };
    addOverview(workbook, report, contexts, cityCaption);
    const presentationTotal: Group = { kind: "presentation", key: "total", name: presentationNames.total };
    const packaged: Group = { kind: "presentation", key: "packaged", name: presentationNames.packaged };
    const draught: Group = { kind: "presentation", key: "draught", name: presentationNames.draught };
    const unclassified: Group = { kind: "presentation", key: "unclassified", name: presentationNames.unclassified };
    addSalesSheet(workbook, "Основной — все категории", contexts.main, contexts.main.rootGroups, "Основной период — все корневые категории", cityCaption, [presentationTotal, unclassified]);
    addSalesSheet(workbook, "Доп — фасованные", contexts.detail, contexts.detail.categories("packaged"), "Дополнительный период — фасованные напитки, все подкатегории", cityCaption, [packaged]);
    addSalesSheet(workbook, "Доп — разливные", contexts.detail, contexts.detail.categories("draught"), "Дополнительный период — разливные напитки, все подкатегории", cityCaption, [draught]);
    addSalesSheet(workbook, "Доп — итоги категорий", contexts.detail, contexts.detail.rootGroups, "Дополнительный период — все корни и DISTINCT итог презентации", cityCaption, [presentationTotal, packaged, draught, unclassified]);
    addShareSheet(workbook, "Доли — основной", contexts.main, cityCaption);
    addShareSheet(workbook, "Доли — дополнительный", contexts.detail, cityCaption);
    addSupplierSheet(workbook, "Поставщики — основной", report.main, cities, cityCaption);
    addSupplierSheet(workbook, "Поставщики — доп", report.detail, cities, cityCaption);
    addResidualSheet(workbook, report, cities, cityCaption);
    addDeclines(workbook, report, contexts, cities);
    addTasks(workbook, report);
    addMethodology(workbook, report, cityCaption);
    addQuality(workbook, report);
    await addAudits(workbook, report, checkpoint);
    await Promise.race([workbook.commit(), interrupted]);
    if (canceled.signal.aborted) throw canceled.signal.reason;
  } catch (error) {
    archive.abort();
    output.destroy();
    throw error;
  } finally {
    output.off("error", onError);
    output.off("close", onClose);
    archive.off("error", onError);
    canceled.abort();
  }
}
