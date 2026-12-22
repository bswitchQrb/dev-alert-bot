/** API のヘルスチェックを叩いて、API と DB が生きているかを確かめる */

/** Render の無料プランは止まっていると起動に 1 分ほどかかるので、長めに待つ */
const TIMEOUT_MS = 90_000;
/** 失敗したら、少し待ってからやり直す */
const RETRY_DELAY_MS = 30_000;
/**
 * やり直すのはここまで。DB につながらず Render が起動をやり直すと、使えるようになるまで 5 分ほどかかることがある。
 * Cron Trigger は 15 分まで動けるので、余裕を持って 6 分にしている
 */
const DEADLINE_MS = 360_000;

export type HealthResult = { ok: true } | { ok: false; reason: string };

interface CheckOptions {
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  retryDelayMs?: number;
  deadlineMs?: number;
  /** テストで時間を進めるために差し替える */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

async function checkOnce(
  url: string,
  fetchFn: NonNullable<CheckOptions['fetchFn']>,
  timeoutMs: number,
): Promise<HealthResult> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { status?: string } | null;
    return body?.status === 'ok' ? { ok: true } : { ok: false, reason: '応答の中身が ok ではない' };
  } catch (e) {
    if (e instanceof DOMException && e.name === 'TimeoutError') return { ok: false, reason: '時間切れ' };
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** 成功するか期限が来るまで、間をあけてやり直す。期限が来たら最後の失敗を返す */
export async function checkHealth(url: string, options: CheckOptions = {}): Promise<HealthResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + (options.deadlineMs ?? DEADLINE_MS);

  for (;;) {
    const result = await checkOnce(url, fetchFn, Math.min(TIMEOUT_MS, Math.max(deadline - now(), 1)));
    if (result.ok) return result;
    if (now() + retryDelayMs >= deadline) return result;
    await sleep(retryDelayMs);
  }
}

/** 通知済みかを覚えておく KV のキー。同じ URL の失敗は 1 日（UTC）に 1 回だけ通知する */
export function healthNotifiedKey(url: string, now: Date): string {
  return `notified:health:${url}:${now.toISOString().slice(0, 10)}`;
}
