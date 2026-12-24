// Minimal HTTP client for the WAHA server (https://waha.devlike.pro).
//
// Configuration lives in the environment, never in code or the DB:
//   WAHA_URL             where the CRM reaches WAHA (e.g. http://waha:3000
//                        on the Docker network)
//   WAHA_API_KEY         WAHA's X-Api-Key
//   WAHA_WEBHOOK_SECRET  HMAC key WAHA signs its webhooks with
//   WAHA_WEBHOOK_URL     optional; defaults to
//                        NEXT_PUBLIC_SITE_URL + /api/whatsapp/waha/webhook

const API_TIMEOUT_MS = 15_000
const SEND_TIMEOUT_MS = 30_000

export interface WahaEnv {
  url: string
  apiKey: string
}

function env(name: string): string | null {
  const v = process.env[name]?.trim()
  return v ? v : null
}

/** WAHA connection settings, or null when WAHA isn't configured. */
export function wahaEnv(): WahaEnv | null {
  const url = env('WAHA_URL')
  const apiKey = env('WAHA_API_KEY')
  if (!url || !apiKey) return null
  return { url: url.replace(/\/+$/, ''), apiKey }
}

export function wahaWebhookSecret(): string | null {
  return env('WAHA_WEBHOOK_SECRET')
}

export function wahaWebhookUrl(): string | null {
  const explicit = env('WAHA_WEBHOOK_URL')
  if (explicit) return explicit
  const site = env('NEXT_PUBLIC_SITE_URL')
  return site ? `${site.replace(/\/+$/, '')}/api/whatsapp/waha/webhook` : null
}

/** True when `url` points at the configured WAHA server. */
export function isWahaUrl(url: string): boolean {
  const e = wahaEnv()
  return !!e && (url === e.url || url.startsWith(`${e.url}/`))
}

export class WahaError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'WahaError'
    this.status = status
  }
}

export class WahaNotConfiguredError extends WahaError {
  constructor() {
    super('WAHA is not configured (WAHA_URL / WAHA_API_KEY)', 503)
    this.name = 'WahaNotConfiguredError'
  }
}

export interface WahaResponse<T = unknown> {
  status: number
  data: T | null
}

/** One call to WAHA's API. Never throws on HTTP errors; throws when WAHA is unreachable. */
export async function wahaRequest<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  opts: { timeoutMs?: number; send?: boolean } = {},
): Promise<WahaResponse<T>> {
  const e = wahaEnv()
  if (!e) throw new WahaNotConfiguredError()
  const response = await fetch(`${e.url}${path}`, {
    method,
    headers: {
      'X-Api-Key': e.apiKey,
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? (opts.send ? SEND_TIMEOUT_MS : API_TIMEOUT_MS)),
  })
  const text = await response.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { status: response.status, data: data as T }
}

/** Like wahaRequest, but a non-2xx answer throws a WahaError with WAHA's message. */
export async function wahaRequestOk<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  opts: { timeoutMs?: number; send?: boolean } = {},
): Promise<T> {
  const r = await wahaRequest<T>(method, path, body, opts)
  if (r.status >= 200 && r.status < 300) return r.data as T
  const d = r.data as { message?: unknown; error?: unknown } | string | null
  const detail =
    typeof d === 'object' && d
      ? String(d.message ?? d.error ?? JSON.stringify(d))
      : String(d ?? '')
  throw new WahaError(`WAHA ${r.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`, r.status)
}
