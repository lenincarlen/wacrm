import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiReplyDebounceMs } from './defaults';

afterEach(() => vi.unstubAllEnvs());

describe('aiReplyDebounceMs', () => {
  it('defaults to 8 seconds', () => {
    vi.stubEnv('AI_REPLY_DEBOUNCE_MS', '');
    expect(aiReplyDebounceMs()).toBe(8_000);
  });

  it('accepts 0 to disable batching', () => {
    vi.stubEnv('AI_REPLY_DEBOUNCE_MS', '0');
    expect(aiReplyDebounceMs()).toBe(0);
  });

  it('caps the wait at 15 seconds', () => {
    vi.stubEnv('AI_REPLY_DEBOUNCE_MS', '60000');
    expect(aiReplyDebounceMs()).toBe(15_000);
  });

  it('falls back to the default on garbage', () => {
    vi.stubEnv('AI_REPLY_DEBOUNCE_MS', '-5');
    expect(aiReplyDebounceMs()).toBe(8_000);
    vi.stubEnv('AI_REPLY_DEBOUNCE_MS', 'abc');
    expect(aiReplyDebounceMs()).toBe(8_000);
  });
});
