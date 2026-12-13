/** API のヘルスチェックを叩いて、API と DB が生きているかを確かめる */

/** Render の無料プランは止まっていると起動に 1 分ほどかかるので、長めに待つ */
const TIMEOUT_MS = 90_000;
/** 1 回目が失敗したら、少し待ってから 1 回だけやり直す */
const RETRY_DELAY_MS = 30_000;

export type HealthResult = { ok: true } | { ok: false; reason: string };

interface CheckOptions {
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  retryDelayMs?: number;
}

async function checkOnce(url: string, fetchFn: NonNullable<CheckOptions['fetchFn']>): Promise<HealthResult> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { status?: string } | null;
    return body?.status === 'ok' ? { ok: true } : { ok: false, reason: '応答の中身が ok ではない' };
  } catch (e) {
    if (e instanceof DOMException && e.name === 'TimeoutError') return { ok: false, reason: '時間切れ' };
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

export async function checkHealth(url: string, options: CheckOptions = {}): Promise<HealthResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const first = await checkOnce(url, fetchFn);
  if (first.ok) return first;
  await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? RETRY_DELAY_MS));
  return checkOnce(url, fetchFn);
}

/** 通知済みかを覚えておく KV のキー。同じ URL の失敗は 1 日（UTC）に 1 回だけ通知する */
export function healthNotifiedKey(url: string, now: Date): string {
  return `notified:health:${url}:${now.toISOString().slice(0, 10)}`;
}
