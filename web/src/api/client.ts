import { appendReportParams } from "./helpers";
import type { ManagementRequest, ManagementSettings } from "./types-management";

export class ReportTransfer {
  readonly startedAt = performance.now();
  receivedBytes = 0;
}

export function trackBody(response: Response, transfer?: ReportTransfer): Response {
  if (!transfer || !response.body || typeof TransformStream === "undefined") return response;
  const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      transfer.receivedBytes += chunk.byteLength;
      controller.enqueue(chunk);
    }
  }));
  return new Response(stream, { headers: response.headers });
}

export async function request<T>(url: string, init?: RequestInit, transfer?: ReportTransfer): Promise<T> {
  const response = await fetch(url, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers
    },
    ...init
  });

  if (!response.ok) {
    throw await responseError(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return trackBody(response, transfer).json() as Promise<T>;
}

export async function responseError(response: Response): Promise<Error> {
  let message = response.status === 503 ? "Сервис временно недоступен (HTTP 503)."
    : response.status >= 500 ? "Не удалось получить данные. Повторите попытку позже."
    : "Не удалось выполнить запрос";
  let code: "ANALYTICS_RELOAD_INCOMPLETE" | "REPORT_UNAVAILABLE" | undefined;
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null) {
      if (response.status === 503 && "code" in body &&
          (body.code === "ANALYTICS_RELOAD_INCOMPLETE" || body.code === "REPORT_UNAVAILABLE")) {
        code = body.code;
      }
      if ((response.status < 500 || code) && "error" in body &&
          typeof body.error === "string" && body.error.trim()) {
        message = body.error;
      }
    }
  } catch {
    // A non-JSON error response still has a useful HTTP status.
  }
  return Object.assign(new Error(message), { statusCode: response.status }, code ? { code } : {});
}

export type SettingsFlight = {
  controller: AbortController;
  promise: Promise<ManagementSettings>;
  subscribers: number;
  settled: boolean;
};

// Only an in-flight transport is shared; completed results are never cached.
let settingsFlight: SettingsFlight | null = null;

export function invalidateSettingsFlight() {
  const flight = settingsFlight;
  settingsFlight = null;
  flight?.controller.abort();
}

export async function authRequest<T>(url: string, init?: RequestInit): Promise<T> {
  invalidateSettingsFlight();
  try {
    return await request<T>(url, init);
  } finally {
    invalidateSettingsFlight();
  }
}

export async function saveManagementSetting<T>(endpoint: string, input: unknown): Promise<T> {
  invalidateSettingsFlight();
  try {
    return await request<T>(`/api/management/settings/${endpoint}`, {
      method: "PUT",
      body: JSON.stringify(input)
    });
  } finally {
    invalidateSettingsFlight();
  }
}

export function loadManagementSettings(signal?: AbortSignal): Promise<ManagementSettings> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Запрос отменён", "AbortError"));
  }

  let flight = settingsFlight;
  if (!flight) {
    const controller = new AbortController();
    const created: SettingsFlight = {
      controller,
      subscribers: 0,
      settled: false,
      promise: request<ManagementSettings>("/api/management/settings", {
        signal: controller.signal,
        cache: "no-store"
      }).finally(() => {
        created.settled = true;
        if (settingsFlight === created) settingsFlight = null;
      })
    };
    settingsFlight = flight = created;
  }

  const shared = flight;
  shared.subscribers += 1;
  return new Promise<ManagementSettings>((resolve, reject) => {
    let finished = false;
    const release = () => {
      if (finished) return false;
      finished = true;
      signal?.removeEventListener("abort", abort);
      shared.subscribers -= 1;
      if (!shared.settled && shared.subscribers === 0) {
        if (settingsFlight === shared) settingsFlight = null;
        shared.controller.abort();
      }
      return true;
    };
    const abort = () => {
      if (release()) reject(new DOMException("Запрос отменён", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    shared.promise.then(
      (data) => {
        if (release()) resolve(data);
      },
      (error: unknown) => {
        if (release()) reject(error);
      }
    );
  });
}

export function managementRequest<T>(
  endpoint: string,
  filters: ManagementRequest,
  signal?: AbortSignal
) {
  const params = new URLSearchParams({ limit: String(filters.limit ?? 20) });
  appendReportParams(params, filters);
  return request<T>(`/api/management/${endpoint}?${params}`, { signal });
}
