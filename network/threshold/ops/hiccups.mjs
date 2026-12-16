// Waiting out an indexer that answers with its own errors. Kept apart from common.mjs, which needs a compiled
// contract to load, so that bundle.mjs (which may run before one exists) can use it too.

const errorText = (e) => {
  const parts = [];
  for (let x = e, i = 0; x && i < 6; x = x.cause, i++) parts.push(x instanceof Error ? `${x.name}: ${x.message}` : String(x));
  return parts.join(' <- ').replace(/\s+/g, ' ').slice(0, 900);
};
const say = (m) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${m}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * An indexer answer that is the indexer's trouble, not ours: worth waiting out. Preview's public indexer answered
 * "Internal Server Error" for minutes on end on 16 Dec 2026 (after a VM restart, while every operator's wallet
 * re-synced), and treating that as fatal made every operator stop, restart and fail again until its loop gave up.
 */
export const indexerHiccup = (e) => /Internal Server Error|CombinedGraphQLErrors|Bad Gateway|Service Unavailable|Gateway Time-?out|\b50[234]\b|socket hang up|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network error/i.test(errorText(e));

/** The pauses between tries when the indexer hiccups: about two and a half minutes in all. */
export const HICCUP_PAUSES_MS = [5_000, 10_000, 20_000, 30_000, 40_000, 45_000];

/** `f()`, tried again after each pause while the indexer hiccups; anything else, or the last try, is thrown. */
export const throughHiccups = async (f, what = 'the indexer', pauses = HICCUP_PAUSES_MS, wait = sleep, tell = say) => {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i >= pauses.length || !indexerHiccup(e)) throw e;
      if (i === 0 || i === pauses.length - 1) tell(`${what}: the indexer didn't answer properly (${errorText(e).slice(0, 120)}); trying again`);
      await wait(pauses[i]);
    }
  }
};
