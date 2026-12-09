import { describe, it, expect } from 'vitest';
import { RateLimiter } from '../../src/dispatch/rate-limiter.js';

describe('RateLimiter', () => {
  it('delays between acquisitions', async () => {
    const limiter = new RateLimiter({
      minDelayMs: 100,
      maxDelayMs: 200,
      burstLimit: 10,
    });

    const start = Date.now();
    await limiter.acquire('chat1');
    await limiter.acquire('chat1');
    const elapsed = Date.now() - start;

    // Second acquire should have waited at least minDelay
    expect(elapsed).toBeGreaterThanOrEqual(90); // small tolerance
  });

  it('allows immediate first acquisition', async () => {
    const limiter = new RateLimiter({
      minDelayMs: 1000,
      maxDelayMs: 2000,
      burstLimit: 10,
    });

    const start = Date.now();
    await limiter.acquire('chat1');
    const elapsed = Date.now() - start;

    expect(elapsed).toBeLessThan(100);
  });

  it('treats different chats independently', async () => {
    const limiter = new RateLimiter({
      minDelayMs: 100,
      maxDelayMs: 200,
      burstLimit: 10,
    });

    const start = Date.now();
    await limiter.acquire('chat1');
    await limiter.acquire('chat2'); // Different chat — should not wait for chat1
    const elapsed = Date.now() - start;

    expect(elapsed).toBeLessThan(100);
  });
});
