// The WAHA session the CRM uses: create/start it with our webhook, read
// its state and QR, log it out. Used by /api/whatsapp/waha/session.

import { wahaEnv, wahaRequest, wahaRequestOk, wahaWebhookSecret, wahaWebhookUrl, WahaError } from './client'
import { WAHA_DEFAULT_SESSION, phoneFromJid } from './ids'

export const WAHA_WEBHOOK_EVENTS = ['message', 'message.ack', 'session.status'] as const

export type WahaPhase = 'not_configured' | 'unreachable' | 'stopped' | 'starting' | 'qr' | 'connected' | 'failed'

export interface WahaSessionState {
  phase: WahaPhase
  /** Raw WAHA status (WORKING, SCAN_QR_CODE, …) when known. */
  status: string | null
  /** Linked phone, digits only. */
  phone: string | null
  name: string | null
}

interface WahaSessionDto {
  status?: string
  me?: { id?: string; pushName?: string } | null
}

/** What's missing from the environment to run WAHA, empty when ready. */
export function missingWahaEnv(): string[] {
  const missing: string[] = []
  if (!process.env.WAHA_URL?.trim()) missing.push('WAHA_URL')
  if (!process.env.WAHA_API_KEY?.trim()) missing.push('WAHA_API_KEY')
  if (!wahaWebhookSecret()) missing.push('WAHA_WEBHOOK_SECRET')
  if (!wahaWebhookUrl()) missing.push('WAHA_WEBHOOK_URL')
  return missing
}

export function sessionConfig() {
  return {
    webhooks: [
      {
        url: wahaWebhookUrl(),
        events: [...WAHA_WEBHOOK_EVENTS],
        hmac: { key: wahaWebhookSecret() },
        retries: { policy: 'exponential', delaySeconds: 2, attempts: 5 },
      },
    ],
    // Groups, statuses, broadcasts and channels never reach the CRM.
    ignore: { status: true, groups: true, channels: true, broadcast: true },
  }
}

export function phaseFromStatus(status: string | null | undefined): WahaPhase {
  switch (status) {
    case 'WORKING':
      return 'connected'
    case 'SCAN_QR_CODE':
      return 'qr'
    case 'STARTING':
      return 'starting'
    case 'FAILED':
      return 'failed'
    default:
      return 'stopped'
  }
}

export async function getWahaSessionState(session: string = WAHA_DEFAULT_SESSION): Promise<WahaSessionState> {
  if (!wahaEnv()) return { phase: 'not_configured', status: null, phone: null, name: null }
  let r
  try {
    r = await wahaRequest<WahaSessionDto>('GET', `/api/sessions/${encodeURIComponent(session)}`)
  } catch {
    return { phase: 'unreachable', status: null, phone: null, name: null }
  }
  if (r.status === 404) return { phase: 'stopped', status: null, phone: null, name: null }
  if (r.status < 200 || r.status >= 300) return { phase: 'unreachable', status: null, phone: null, name: null }
  const status = typeof r.data?.status === 'string' ? r.data.status : null
  return {
    phase: phaseFromStatus(status),
    status,
    phone: phoneFromJid(r.data?.me?.id ?? ''),
    name: r.data?.me?.pushName?.trim() || null,
  }
}

/** Creates the session (or refreshes its webhook config) and starts it. */
export async function startWahaSession(session: string = WAHA_DEFAULT_SESSION): Promise<void> {
  const config = sessionConfig()
  const existing = await wahaRequest<WahaSessionDto>('GET', `/api/sessions/${encodeURIComponent(session)}`)
  if (existing.status === 404) {
    await wahaRequestOk('POST', '/api/sessions', { name: session, start: true, config })
    return
  }
  if (existing.status < 200 || existing.status >= 300) {
    throw new WahaError(`WAHA ${existing.status}`, existing.status)
  }
  // PUT replaces the config (and restarts a running session).
  await wahaRequestOk('PUT', `/api/sessions/${encodeURIComponent(session)}`, { name: session, config })
  const after = await wahaRequest<WahaSessionDto>('GET', `/api/sessions/${encodeURIComponent(session)}`)
  if (after.data?.status === 'STOPPED') {
    await wahaRequestOk('POST', `/api/sessions/${encodeURIComponent(session)}/start`)
  }
}

/** The current QR as a PNG data URL, or null when WhatsApp isn't asking for one. */
export async function getWahaQr(session: string = WAHA_DEFAULT_SESSION): Promise<string | null> {
  const e = wahaEnv()
  if (!e) return null
  const res = await fetch(`${e.url}/api/${encodeURIComponent(session)}/auth/qr?format=image`, {
    headers: { 'X-Api-Key': e.apiKey, Accept: 'image/png' },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  if (!res?.ok) return null
  const type = res.headers.get('content-type') ?? ''
  if (type.includes('application/json')) {
    const data = (await res.json().catch(() => null)) as { mimetype?: string; data?: string } | null
    return data?.data ? `data:${data.mimetype || 'image/png'};base64,${data.data}` : null
  }
  const buffer = Buffer.from(await res.arrayBuffer())
  return buffer.length ? `data:image/png;base64,${buffer.toString('base64')}` : null
}

/** Unlinks the phone (WhatsApp drops the device) and deletes the session's data. */
export async function logoutWahaSession(session: string = WAHA_DEFAULT_SESSION): Promise<void> {
  await wahaRequest('POST', `/api/sessions/${encodeURIComponent(session)}/logout`).catch(() => undefined)
  await wahaRequest('DELETE', `/api/sessions/${encodeURIComponent(session)}`).catch(() => undefined)
}
