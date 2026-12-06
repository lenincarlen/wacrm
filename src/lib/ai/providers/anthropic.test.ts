import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildAnthropicRequest,
  normalizeForAnthropic,
  supportsRefusalFallback,
} from './anthropic';
import { aiEffort } from '../defaults';

afterEach(() => vi.unstubAllEnvs());

describe('buildAnthropicRequest', () => {
  const base = {
    model: 'claude-opus-5-5',
    systemPrompt: 'Eres Danny',
    messages: [{ role: 'user' as const, content: 'Hola' }],
  };

  it('sends the system prompt as a cacheable block and caches the prefix', () => {
    const body = buildAnthropicRequest(base);
    expect(body.system).toEqual([
      {
        type: 'text',
        text: 'Eres Danny',
        cache_control: { type: 'ephemeral' },
      },
    ]);
    expect(body.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('omits effort unless AI_EFFORT is set to a known level', () => {
    expect(buildAnthropicRequest(base).output_config).toBeUndefined();
    vi.stubEnv('AI_EFFORT', 'LOW');
    expect(buildAnthropicRequest(base).output_config).toEqual({
      effort: 'low',
    });
    vi.stubEnv('AI_EFFORT', 'turbo');
    expect(buildAnthropicRequest(base).output_config).toBeUndefined();
  });

  it('adds the refusal fallback only for models that support it', () => {
    const capable = buildAnthropicRequest(base);
    expect(capable.fallbacks).toBe('default');
    expect(capable.betas).toEqual(['server-side-fallback-2026-07-01']);

    const older = buildAnthropicRequest({ ...base, model: 'claude-haiku-4-5' });
    expect(older.fallbacks).toBeUndefined();
    expect(older.betas).toBeUndefined();
  });
});

describe('supportsRefusalFallback', () => {
  it('matches exact model ids, ignoring surrounding spaces', () => {
    expect(supportsRefusalFallback(' claude-sonnet-5-5 ')).toBe(true);
    expect(supportsRefusalFallback('claude-haiku-5-5')).toBe(false);
    expect(supportsRefusalFallback('claude-opus-5-5-fast')).toBe(false);
  });
});

describe('normalizeForAnthropic', () => {
  it('merges consecutive customer messages into one turn', () => {
    expect(
      normalizeForAnthropic([
        { role: 'user', content: 'Hola' },
        { role: 'user', content: 'quería un vuelo' },
      ])
    ).toEqual([{ role: 'user', content: 'Hola\n\nquería un vuelo' }]);
  });

  it('never returns an empty transcript', () => {
    expect(
      normalizeForAnthropic([{ role: 'assistant', content: 'Hola' }])
    ).toHaveLength(1);
  });
});

describe('aiEffort', () => {
  it('returns null when unset', () => {
    vi.stubEnv('AI_EFFORT', '');
    expect(aiEffort()).toBeNull();
  });
});
