import Anthropic from '@anthropic-ai/sdk'
import { AiError, type ChatMessage, type ProviderResult } from '../types'
import { MAX_OUTPUT_TOKENS, aiEffort } from '../defaults'
import { mergeConsecutive, normalizeUsage, type ProviderArgs } from './shared'
import { getT } from '@/lib/i18n/translate'

const t = getT('LibErrors')

/**
 * Models that accept the server-side refusal fallback (`fallbacks:
 * "default"`). The admin picks the model as free text, so the parameter
 * is only sent when the id is one we know supports it — sending it to an
 * older model would turn every reply into a 400.
 */
const FALLBACK_CAPABLE_MODELS = new Set([
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
  'claude-fable-5-2',
  'claude-fable-5-1',
])

const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

export function supportsRefusalFallback(model: string): boolean {
  return FALLBACK_CAPABLE_MODELS.has(model.trim())
}

/**
 * Anthropic's Messages API requires strictly alternating roles that
 * begin with `user`. Merge consecutive turns, then drop any leading
 * assistant turns (an agent greeting before the customer said anything)
 * so the transcript always starts on the customer. Guarantees a valid,
 * non-empty payload.
 */
export function normalizeForAnthropic(messages: ChatMessage[]): ChatMessage[] {
  const merged = mergeConsecutive(messages)
  while (merged.length > 0 && merged[0].role === 'assistant') {
    merged.shift()
  }
  if (merged.length === 0) {
    return [{ role: 'user', content: '(The customer has not sent a message yet.)' }]
  }
  return merged
}

/**
 * Build the request body. Exported for tests.
 *
 * - The system prompt is sent as a cacheable block, and top-level
 *   `cache_control` caches the conversation prefix too, so each turn of
 *   a long chat only pays full price for the newest messages.
 * - `effort` is sent only when `AI_EFFORT` is set (older models reject it).
 * - `fallbacks` is sent only for models known to support it.
 */
export function buildAnthropicRequest(
  args: Pick<ProviderArgs, 'model' | 'systemPrompt' | 'messages'>,
): Anthropic.Beta.MessageCreateParamsNonStreaming {
  const { model, systemPrompt, messages } = args
  const effort = aiEffort()
  const body: Anthropic.Beta.MessageCreateParamsNonStreaming = {
    model,
    max_tokens: MAX_OUTPUT_TOKENS,
    cache_control: { type: 'ephemeral' },
    system: [
      { type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } },
    ],
    messages: normalizeForAnthropic(messages),
  }
  if (effort) body.output_config = { effort }
  if (supportsRefusalFallback(model)) {
    body.betas = [FALLBACK_BETA]
    body.fallbacks = 'default'
  }
  return body
}

/**
 * Call Anthropic's Messages API with the account's own key through the
 * official SDK. Returns the raw assistant text + token usage (handoff
 * parsing happens in `generateReply`). A safety refusal comes back as
 * `refused: true` so the caller hands the thread to a human instead of
 * sending an empty reply.
 */
export async function generateAnthropic(args: ProviderArgs): Promise<ProviderResult> {
  const { apiKey, timeoutMs } = args

  const client = new Anthropic({
    apiKey,
    timeout: timeoutMs,
    // No SDK retries: the reply runs inside the webhook's `after()`
    // budget, and a retried timeout would overrun it. A failed call
    // already falls back to a human.
    maxRetries: 0,
    // Resolve fetch at call time so tests can stub the global.
    fetch: (input, init) => globalThis.fetch(input, init),
  })

  let response: Anthropic.Beta.BetaMessage
  try {
    response = await client.beta.messages.create(buildAnthropicRequest(args))
  } catch (err) {
    throw toAiError(err)
  }

  const usage = normalizeUsage({
    prompt: response.usage?.input_tokens,
    completion: response.usage?.output_tokens,
  })

  if (response.stop_reason === 'refusal') {
    return { text: '', usage, refused: true }
  }

  const text = response.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim()
  if (!text) {
    throw new AiError(t('ai.emptyResponse', { provider: 'Anthropic' }), {
      code: 'empty_response',
    })
  }
  return { text, usage }
}

/** Map SDK errors (most specific first) onto our typed `AiError`. */
export function toAiError(err: unknown): AiError {
  if (err instanceof AiError) return err
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return new AiError(t('ai.timeout'), { code: 'timeout', status: 504 })
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new AiError(t('ai.unreachable', { message: err.message }), {
      code: 'network_error',
      status: 502,
    })
  }
  if (
    err instanceof Anthropic.AuthenticationError ||
    err instanceof Anthropic.PermissionDeniedError
  ) {
    return withDetail(t('ai.invalidKey', { provider: 'Anthropic' }), err, {
      code: 'invalid_key',
      status: 401,
    })
  }
  if (err instanceof Anthropic.RateLimitError) {
    return withDetail(t('ai.rateLimited', { provider: 'Anthropic' }), err, {
      code: 'rate_limited',
      status: 502,
    })
  }
  if (err instanceof Anthropic.APIError) {
    return withDetail(
      t('ai.apiError', { provider: 'Anthropic', status: String(err.status ?? '') }),
      err,
      { code: 'provider_error', status: 502 },
    )
  }
  const msg = err instanceof Error ? err.message : String(err)
  return new AiError(t('ai.unreachable', { message: msg }), {
    code: 'network_error',
    status: 502,
  })
}

function withDetail(
  base: string,
  err: InstanceType<typeof Anthropic.APIError>,
  opts: { code: string; status: number },
): AiError {
  const body = err.error as { error?: { message?: unknown } } | undefined
  const detail =
    typeof body?.error?.message === 'string' ? body.error.message : ''
  return new AiError(detail ? `${base}: ${detail}` : base, opts)
}
