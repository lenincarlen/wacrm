import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getWahaSessionState, missingWahaEnv, phaseFromStatus, sessionConfig, startWahaSession } from './session'

type Call = { method: string; path: string; body: unknown }
let calls: Call[]
let replies: Record<string, Array<{ status: number; body?: unknown }>>

beforeEach(() => {
  vi.stubEnv('WAHA_URL', 'http://waha:3000')
  vi.stubEnv('WAHA_API_KEY', 'k')
  vi.stubEnv('WAHA_WEBHOOK_SECRET', 's')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://crm.example.com/')
  vi.stubEnv('WAHA_WEBHOOK_URL', '')
  calls = []
  replies = {}
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      const path = url.replace('http://waha:3000', '')
      calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined })
      const queue = replies[`${method} ${path}`] ?? []
      const r = queue.length > 1 ? queue.shift()! : (queue[0] ?? { status: 200, body: {} })
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status })
    }),
  )
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('WAHA session', () => {
  it('webhook config points at the CRM with HMAC and the three events', () => {
    expect(sessionConfig().webhooks[0]).toMatchObject({
      url: 'https://crm.example.com/api/whatsapp/waha/webhook',
      events: ['message', 'message.ack', 'session.status'],
      hmac: { key: 's' },
    })
    expect(missingWahaEnv()).toEqual([])
    vi.stubEnv('WAHA_WEBHOOK_SECRET', '')
    expect(missingWahaEnv()).toEqual(['WAHA_WEBHOOK_SECRET'])
  })

  it('creates the session when it does not exist', async () => {
    replies['GET /api/sessions/default'] = [{ status: 404 }]
    await startWahaSession()
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/sessions/default', 'POST /api/sessions'])
    expect(calls[1].body).toMatchObject({ name: 'default', start: true })
  })

  it('refreshes the config of an existing session and starts it if stopped', async () => {
    replies['GET /api/sessions/default'] = [{ status: 200, body: { status: 'STOPPED' } }, { status: 200, body: { status: 'STOPPED' } }]
    await startWahaSession()
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/sessions/default',
      'PUT /api/sessions/default',
      'GET /api/sessions/default',
      'POST /api/sessions/default/start',
    ])
  })

  it('reads the state and linked phone', async () => {
    replies['GET /api/sessions/default'] = [{ status: 200, body: { status: 'WORKING', me: { id: '34667274538@c.us', pushName: 'Paisa' } } }]
    expect(await getWahaSessionState()).toEqual({ phase: 'connected', status: 'WORKING', phone: '34667274538', name: 'Paisa' })
    vi.stubEnv('WAHA_URL', '')
    expect((await getWahaSessionState()).phase).toBe('not_configured')
  })

  it('phaseFromStatus', () => {
    expect(phaseFromStatus('SCAN_QR_CODE')).toBe('qr')
    expect(phaseFromStatus('FAILED')).toBe('failed')
    expect(phaseFromStatus(undefined)).toBe('stopped')
  })
})
