import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Download } from "lucide-react";
import { compensationBases, retailFallbackNotice } from "../../../api/src/services/marketing-compensation-presentation";
import type { CompensationCalculationMode } from "../api";
import { ReportProgress } from "../ReportProgress";
import type { DownloadState } from "./types";

/** Buttons that replace each other while a request runs: keyboard focus moves to the button that took the place. */
export function ActionGroup({ state, children }: { state: unknown; children: ReactNode }) {
  const group = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  useLayoutEffect(() => {
    if (held.current && document.activeElement === document.body) {
      group.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    }
  }, [state]);
  return <div ref={group} className="action-group" onFocus={() => { held.current = true; }}
    // React reports no blur for a button it removes, so only leaving on purpose releases the focus.
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) held.current = false; }}>{children}</div>;
}

export function ExcelDownload({ state, onStart, onCancel }: { state: DownloadState | null; onStart: () => void; onCancel: () => void }) {
  return <ActionGroup state={state?.status}>
    {state?.status === "loading" ? <>
      <ReportProgress transfer={state.transfer} excel />
      <button type="button" className="compensation-button" onClick={onCancel}>Отменить</button>
    </> : state?.status === "error" ? <div className="compensation-error" role="alert">
      <p>Не удалось скачать Excel. Повторите попытку.</p>
      <button type="button" className="compensation-button" onClick={onStart}>Повторить</button>
      <details className="compensation-method"><summary>Подробности ошибки</summary><div><p>{state.message}</p></div></details>
    </div> : <>
      <button type="button" className="compensation-button" onClick={onStart}><Download size={17} aria-hidden="true" />Скачать Excel</button>
      {state?.status === "success" && <p className="compensation-note" role="status">{state.message}</p>}
    </>}
  </ActionGroup>;
}

export function CalculationMethod({ mode }: { mode: CompensationCalculationMode }) {
  const basis = compensationBases[mode];
  return <details className="compensation-method">
    <summary>Как считается</summary>
    <div>
      {mode === "purchase-title" ? <>
        <p>{basis.priceSource} Для возврата берём дату и магазин возврата, а не исходной продажи. Это цена последнего поступления, а не цена партии.</p>
        <p>{basis.percentageSource} Например, «Иртыш Сауда ноябрь 2026 26%» означает 26%; 2026 не участвует в расчёте.</p>
        <p>{retailFallbackNotice} Для такой строки используется процент в начале названия правила скидки, а не из названия акции.</p>
      </> : <>
        <p>Розничная цена до скидки — поле «Цена» той же строки продажи или возврата в 1С. Цена другой продажи, выручка и установки цен не подставляются.</p>
        <p>Процент — только префикс названия правила скидки, например «18,57% в строке…». Название акции и числовое поле скидки не используются. Товары берутся из сегмента номенклатуры правила.</p>
      </>}
      <p>Количество — продажи со своим знаком минус абсолютное количество возвратов. Разные цены одного товара показаны отдельными строками. Компенсация на единицу = цена × процент ÷ 100. Компенсация строки = сумма на единицу × нетто количество по этой цене. Округление HALF_UP до двух знаков: сначала на единицу, затем по строке. Итоги — сумма округлённых строк, включая корректировки возвратов.</p>
      <p>В расчёт входят подтверждённые дни действия акции. Итог рассчитанной части — сумма строк, для которых известны цена, процент и количество. Если ни одной такой строки нет, 0 ₸ означает, что в итог ничего не вошло, а не нулевую компенсацию. Причины указаны отдельно.</p>
      <p>Один товар может входить в несколько активностей: компенсация рассчитывается для каждой отдельно, без распределения продаж между активностями.</p>
    </div>
  </details>;
}
