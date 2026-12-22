import { describe, expect, it, vi } from 'vitest';
import { checkHealth, healthNotifiedKey } from '../src/health';
import { healthFailedMessage } from '../src/discord';

const URL = 'https://api.example.com/api/health';
const ok = () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
const down = () => new Response(JSON.stringify({ status: 'error' }), { status: 503 });

/** 本当には待たずに、時間だけ進める時計 */
function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe('checkHealth', () => {
  it('200 で status が ok なら成功', async () => {
    const fetchFn = vi.fn(async () => ok());
    expect(await checkHealth(URL, { fetchFn })).toEqual({ ok: true });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('1 回目が失敗しても、やり直しで成功すれば成功（Render の起動待ちなど）', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(down()).mockResolvedValueOnce(ok());
    expect(await checkHealth(URL, { fetchFn, retryDelayMs: 0 })).toEqual({ ok: true });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('やり直しても 503 なら失敗で、最後の状態を返す', async () => {
    const fetchFn = vi.fn(async () => down());
    expect(await checkHealth(URL, { fetchFn, ...fakeClock() })).toEqual({ ok: false, reason: 'HTTP 503' });
    expect(fetchFn.mock.calls.length).toBeGreaterThan(1);
  });

  it('つながらない・時間切れも失敗として扱う', async () => {
    const fetchFn = vi.fn(async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    });
    expect(await checkHealth(URL, { fetchFn, ...fakeClock() })).toEqual({ ok: false, reason: '時間切れ' });
  });

  it('200 でも status が ok でなければ失敗', async () => {
    const fetchFn = vi.fn(async () => new Response('<html>maintenance</html>', { status: 200 }));
    expect(await checkHealth(URL, { fetchFn, ...fakeClock() })).toEqual({ ok: false, reason: '応答の中身が ok ではない' });
  });

  it('起動のやり直しで遅れても、期限まではやり直し続ける（Render が起動に何度か失敗したときなど）', async () => {
    const clock = fakeClock();
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(down())
      .mockResolvedValueOnce(down())
      .mockResolvedValueOnce(down())
      .mockResolvedValueOnce(ok());
    const result = await checkHealth(URL, { fetchFn, ...clock, retryDelayMs: 30_000, deadlineMs: 360_000 });
    expect(result).toEqual({ ok: true });
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it('期限が来たらやめて、最後の状態を返す', async () => {
    const clock = fakeClock();
    const fetchFn = vi.fn(async () => {
      clock.advance(90_000); // 毎回時間切れまで待たされる
      return down();
    });
    const result = await checkHealth(URL, { fetchFn, ...clock, retryDelayMs: 30_000, deadlineMs: 360_000 });
    expect(result).toEqual({ ok: false, reason: 'HTTP 503' });
    // 0〜90 秒、120〜210 秒、240〜330 秒の 3 回。次は 360 秒からで期限に届くので、やらない
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('待ち時間の上限をつけて呼ぶ', async () => {
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return ok();
    });
    await checkHealth(URL, { fetchFn });
  });
});

describe('healthNotifiedKey', () => {
  it('同じ日（UTC）なら同じキーになり、1 日 1 回だけ通知する', () => {
    const a = healthNotifiedKey(URL, new Date('2026-12-13T00:00:00Z'));
    const b = healthNotifiedKey(URL, new Date('2026-12-13T18:00:00Z'));
    const c = healthNotifiedKey(URL, new Date('2026-12-14T00:00:00Z'));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe('healthFailedMessage', () => {
  it('どの URL がなぜ失敗したかと、Supabase の一時停止の可能性を書く', () => {
    const embed = healthFailedMessage(URL, '時間切れ').embeds[0];
    expect(embed.title).toContain('ヘルスチェック');
    expect(embed.description).toContain(URL);
    expect(embed.description).toContain('時間切れ');
    expect(embed.description).toContain('Supabase');
  });
});
