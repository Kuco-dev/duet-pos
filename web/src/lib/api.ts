import type { ApiErrorBody } from "@shared/types.ts";

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let csrfToken: string | null = null;
let onAuthLost: ((code: string) => void) | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function setAuthLostHandler(fn: (code: string) => void): void {
  onAuthLost = fn;
}

async function request<T>(method: string, url: string, body?: unknown, opts: { raw?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  if (method !== "GET" && csrfToken) headers["x-csrf-token"] = csrfToken;
  let res: Response;
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "NETWORK", "서버에 연결할 수 없습니다. POS 서버가 실행 중인지, 같은 네트워크인지 확인하세요.");
  }
  if (!res.ok) {
    let err: ApiErrorBody | null = null;
    try {
      err = (await res.json()) as ApiErrorBody;
    } catch {
      // not JSON
    }
    const code = err?.error.code ?? `HTTP_${res.status}`;
    if ((res.status === 401 && code === "UNAUTHENTICATED") || res.status === 423) onAuthLost?.(code);
    throw new ApiError(res.status, code, err?.error.message ?? `요청에 실패했습니다. (${res.status})`, err?.error.details);
  }
  if (opts.raw) return res as unknown as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const api = {
  get: <T>(url: string) => request<T>("GET", url),
  post: <T>(url: string, body: unknown = {}) => request<T>("POST", url, body),
  patch: <T>(url: string, body: unknown = {}) => request<T>("PATCH", url, body),
  put: <T>(url: string, body: unknown = {}) => request<T>("PUT", url, body),
  del: <T>(url: string) => request<T>("DELETE", url),
  upload: <T>(url: string, file: File | Blob, name = "file") => {
    const fd = new FormData();
    fd.append(name, file);
    return request<T>("POST", url, fd);
  },
};

/** Downloads via fetch so auth/cookies apply and errors surface as messages. */
export async function download(url: string, fallbackName: string): Promise<void> {
  const res = await request<Response>("GET", url, undefined, { raw: true });
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") ?? "";
  const m = /filename\*=UTF-8''([^;]+)/.exec(cd);
  const name = m ? decodeURIComponent(m[1]) : fallbackName;
  saveBlob(blob, name);
}

export function saveBlob(blob: Blob, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export function newIdempotencyKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function deviceId(): string {
  const KEY = "pos.deviceId";
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = newIdempotencyKey().slice(0, 24);
    localStorage.setItem(KEY, id);
  }
  return id;
}
