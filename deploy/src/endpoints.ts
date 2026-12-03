/**
 * Another indexer than the network's usual one: your own, for example.
 *
 * NIGHTCAST_INDEXER_URL is its GraphQL address (http or https) and NIGHTCAST_INDEXER_WS its
 * WebSocket address (ws or wss). They go together. Nothing, or `blockfrost`, means the usual one.
 * NIGHTCAST_NODE_URL / NIGHTCAST_NODE_WS do the same for the node (network.ts).
 *
 * This is its own small file because both the endpoints (network.ts) and the saved wallet state
 * (wallet.ts) depend on it.
 */
import { createHash } from 'node:crypto';

export type OwnIndexer = { indexer: string; indexerWS: string };
type Env = Record<string, string | undefined>;

const named = (v: string | undefined): string | undefined => {
  const s = v?.trim();
  return s && s !== 'blockfrost' ? s : undefined;
};

/** The indexer NIGHTCAST_INDEXER_URL and NIGHTCAST_INDEXER_WS name; undefined for the network's usual one. Throws if they don't make sense. */
export const ownIndexer = (env: Env = process.env): OwnIndexer | undefined => {
  const indexer = named(env.NIGHTCAST_INDEXER_URL);
  const indexerWS = named(env.NIGHTCAST_INDEXER_WS);
  if (!indexer && !indexerWS) return undefined;
  if (!indexer || !indexerWS) {
    throw new Error(
      'NIGHTCAST_INDEXER_URL and NIGHTCAST_INDEXER_WS go together: the indexer\'s GraphQL address (http or https) and its WebSocket address (ws or wss). ' +
        `Only ${indexer ? 'NIGHTCAST_INDEXER_URL' : 'NIGHTCAST_INDEXER_WS'} is set.`,
    );
  }
  const check = (name: string, value: string, schemes: string[]): void => {
    let scheme: string;
    try {
      scheme = new URL(value).protocol.replace(/:$/, '');
    } catch {
      throw new Error(`${name} is not an address`);
    }
    if (!schemes.includes(scheme)) throw new Error(`${name} must start with ${schemes.map((s) => `${s}://`).join(' or ')}`);
  };
  check('NIGHTCAST_INDEXER_URL', indexer, ['http', 'https']);
  check('NIGHTCAST_INDEXER_WS', indexerWS, ['ws', 'wss']);
  return { indexer, indexerWS };
};

/**
 * A mark for the files that hold what a wallet read from an indexer: empty for the network's usual
 * indexer (so existing files keep their names), and `-at-<8 hex>` for another one.
 *
 * A saved wallet state, and the place where the DUST history reaches ledger 9, are positions in
 * an indexer's own numbering of events, and two indexers of the same chain need not number them
 * alike. So what was read from one indexer must never be resumed against another: with the mark
 * in the file names, a wallet pointed at another indexer starts a fresh sync there, and what it
 * read from the usual one is still there if it is pointed back.
 */
export const indexerTag = (env: Env = process.env): string => {
  const own = ownIndexer(env);
  if (!own) return '';
  const u = new URL(own.indexer);
  return `-at-${createHash('sha256').update(`${u.host}${u.pathname.replace(/\/+$/, '')}`).digest('hex').slice(0, 8)}`;
};
