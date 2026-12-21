import { ReportTransfer, responseError, trackBody } from "./client";

export function downloadFilename(disposition: string | null): string {
  const extended = disposition?.match(/filename\*\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  const encoded = (extended?.[1] ?? extended?.[2])?.trim().match(/^UTF-8'[^']*'(.*)$/i);
  let filename: string | undefined;
  if (encoded) {
    try {
      filename = decodeURIComponent(encoded[1]);
    } catch {
      // Fall back to the standard filename if an extended name is malformed.
    }
  }
  if (!filename) {
    const plain = disposition?.match(/(?:^|;)\s*filename\s*=\s*(?:"((?:\\.|[^"])*)"|([^;]+))/i);
    filename = plain?.[1]?.replace(/\\(.)/g, "$1") ?? plain?.[2]?.trim();
  }
  filename = filename?.replace(/[\\/\u0000-\u001f\u007f]/g, "");
  if (!filename) throw new Error("Сервер не передал имя Excel-файла");
  return filename;
}

export async function hasZipEndRecord(blob: Blob): Promise<boolean> {
  const recordSize = 22;
  if (blob.size < recordSize) return false;
  const tail = new DataView(await blob.slice(-(recordSize + 0xffff)).arrayBuffer());
  for (let offset = tail.byteLength - recordSize; offset >= 0; offset--) {
    // The record's comment length must account for all remaining bytes.
    if (tail.getUint32(offset) === 0x504b0506 &&
        tail.getUint16(offset + 20, true) === tail.byteLength - offset - recordSize) return true;
  }
  return false;
}

export async function downloadWorkbook(url: string, signal?: AbortSignal, transfer?: ReportTransfer) {
  const response = await fetch(url, {
    credentials: "include",
    cache: "no-store",
    headers: { Accept: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    signal
  });
  if (!response.ok) throw await responseError(response);
  const filename = downloadFilename(response.headers.get("Content-Disposition"));
  const rowsHeader = Number(response.headers.get("X-Report-Rows"));
  const blob = await trackBody(response, transfer).blob();
  if (!(await hasZipEndRecord(blob))) {
    throw new Error("Excel-файл получен не полностью. Повторите выгрузку.");
  }
  return {
    blob, filename,
    rows: Number.isFinite(rowsHeader) ? rowsHeader : null,
    cache: response.headers.get("X-Report-Cache"),
    serverTiming: response.headers.get("Server-Timing")
  };
}
