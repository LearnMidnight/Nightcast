/**
 * A contract's state from the node's newest block, ahead of the indexer (opt-in: NIGHTCAST_NODE_STATE=1).
 *
 * The indexer shows a block once it is final, two or three blocks (12 to 18 s) after the node has it: measured on
 * Demeter, Preprod, 2 Jan 2027 (best 4,088,490, final 4,088,487, indexer 4,088,488). A LunaSpin spin waits for that
 * twice: the oracle notices a request only when the indexer shows it, and the website sees the answer only when
 * the indexer shows that. The node's `midnight_contractState` gives the same state at its newest block.
 *
 * `withNodeContractState` wraps a PublicDataProvider so that its two unpinned state reads
 * (`queryContractState`, `queryZSwapAndContractState`) carry the node's contract state, while the ledger
 * parameters and the Zswap state still come from the indexer. Reads pinned to a block, and everything else,
 * go to the indexer unchanged. If the node doesn't answer, or gives nothing, the indexer's state is used.
 *
 * A block this new can, rarely, be replaced before it is final. Used for reading, that only shows something a
 * few seconds early. Used to build a transaction (the oracle's `fulfil`), the node that takes the transaction must
 * have the block too: `untilNodeHas` waits for that before sending.
 */
import { SerializedContractState } from '@midnight-ntwrk/midnight-js/types';
import { ledgerVersionOfContractState } from '@midnight-ntwrk/midnight-js/utils';
import { rpc } from './http-submit.js';

type Env = Record<string, string | undefined>;
export type Rpc = (url: string, method: string, params: unknown[], ms: number) => Promise<unknown>;

export const nodeStateEnabled = (env: Env = process.env): boolean => env.NIGHTCAST_NODE_STATE === '1';

/** The node's newest block: its height and hash. */
export const newestBlock = async (url: string, ms = 10_000, call: Rpc = rpc): Promise<{ height: number; hash: string }> => {
  const hash = String(await call(url, 'chain_getBlockHash', [], ms));
  const header = (await call(url, 'chain_getHeader', [hash], ms)) as { number?: string } | null;
  const height = Number(header?.number);
  if (!/^0x[0-9a-f]{64}$/i.test(hash) || !Number.isInteger(height) || height <= 0) throw new Error('the node gave no newest block');
  return { height, hash };
};

/** A contract's state at the node's newest block (the bytes as the node serves them), or null if it has none. */
export const readNodeState = async (
  url: string,
  address: string,
  ms = 10_000,
  call: Rpc = rpc,
): Promise<{ height: number; hash: string; raw: Uint8Array } | null> => {
  const at = await newestBlock(url, ms, call);
  const out = await call(url, 'midnight_contractState', [address, at.hash], ms);
  if (out === null || out === undefined || out === '') return null;
  const hex = String(out).replace(/^0x/, '');
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) throw new Error('the node gave a contract state that is not hex');
  return { ...at, raw: new Uint8Array(Buffer.from(hex, 'hex')) };
};

type Era = string;
type StateRead = { contractState: unknown; ledgerParameters?: { era?: Era } | unknown } & Record<string, unknown>;
export type StateReads = {
  queryContractState(address: string, config?: unknown): Promise<unknown>;
  queryZSwapAndContractState(address: string, config?: unknown): Promise<unknown>;
};

export type NodeStateOptions = {
  url: string;
  ms?: number;
  call?: Rpc;
  /** Told when the node couldn't be read (the indexer's state is used that time). Once a minute at most. */
  log?: (msg: string) => void;
  now?: () => number;
};

const unpinned = (config: unknown): boolean =>
  config === undefined || config === null || (typeof config === 'object' && (config as { type?: unknown }).type === 'latest' && Object.keys(config).length === 1);

/**
 * The provider, with the node's contract state in its two unpinned state reads. `newestHeight()` gives the height of
 * the newest block a read used (0 before any), for `untilNodeHas`.
 */
export const withNodeContractState = <P extends StateReads>(inner: P, o: NodeStateOptions): P & { newestHeight(): number } => {
  const ms = o.ms ?? 10_000;
  const call = o.call ?? rpc;
  const now = o.now ?? Date.now;
  let height = 0;
  let toldAt = -Infinity;
  const tell = (why: string) => {
    if (now() - toldAt < 60_000) return;
    toldAt = now();
    o.log?.(`Couldn't read the contract from the node, so the indexer's state was used: ${why}`);
  };
  const merge = async (address: string, read: Promise<unknown>): Promise<unknown> => {
    const [r, n] = await Promise.all([
      read,
      readNodeState(o.url, address, ms, call).catch((err: unknown) => {
        tell(err instanceof Error ? err.message.slice(0, 200) : String(err));
        return null;
      }),
    ]);
    if (!r || !n) return r;
    const indexed = r as StateRead;
    let contractState: unknown;
    try {
      const era = ledgerVersionOfContractState(n.raw);
      const paramsEra = (indexed.ledgerParameters as { era?: Era } | undefined)?.era;
      if (paramsEra !== undefined && paramsEra !== era) {
        tell(`the node's state is of ledger ${era}, the indexer's parameters of ${paramsEra}`);
        return r;
      }
      contractState = SerializedContractState.fromBytes(era, n.raw);
    } catch (err) {
      tell(err instanceof Error ? err.message.slice(0, 200) : String(err));
      return r;
    }
    if (n.height > height) height = n.height;
    return { ...indexed, contractState };
  };
  const overrides = {
    queryContractState: (address: string, config?: unknown) =>
      unpinned(config) ? merge(address, inner.queryContractState(address, config)) : inner.queryContractState(address, config),
    queryZSwapAndContractState: (address: string, config?: unknown) =>
      unpinned(config) ? merge(address, inner.queryZSwapAndContractState(address, config)) : inner.queryZSwapAndContractState(address, config),
    newestHeight: () => height,
  };
  return new Proxy(inner, {
    get(target, prop) {
      if (Object.prototype.hasOwnProperty.call(overrides, prop)) return overrides[prop as keyof typeof overrides];
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as P & { newestHeight(): number };
};

/**
 * Wait until the node at `url` has a block at least `height` high (at most `maxMs`, default 30 s), so a transaction
 * built on that block's state isn't judged on an older one. Resolves either way; says whether it got there.
 */
export const untilNodeHas = async (
  url: string,
  height: number,
  o: { maxMs?: number; everyMs?: number; ms?: number; call?: Rpc; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<boolean> => {
  if (height <= 0) return true;
  const call = o.call ?? rpc;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((t: number) => new Promise<void>((ok) => setTimeout(ok, t)));
  const until = now() + (o.maxMs ?? 30_000);
  for (;;) {
    try {
      const h = (await call(url, 'chain_getHeader', [], o.ms ?? 10_000)) as { number?: string } | null;
      if (Number(h?.number) >= height) return true;
    } catch {
      /* asked again below */
    }
    if (now() >= until) return false;
    await sleep(o.everyMs ?? 1_000);
  }
};

/**
 * The midnight provider, waiting before each submission until `url` (the first node transactions go to) has the
 * newest block any state read used. A transaction built on a block the node doesn't have yet would be refused, and
 * a refused transaction keeps its fee coins booked for hours.
 */
export const submitAfterNodeHas = <M extends { submitTx(tx: never): Promise<unknown> }>(
  midnight: M,
  url: string,
  newestHeight: () => number,
  log?: (msg: string) => void,
  wait: typeof untilNodeHas = untilNodeHas,
): M =>
  new Proxy(midnight, {
    get(target, prop) {
      if (prop === 'submitTx') {
        return async (tx: never) => {
          const h = newestHeight();
          if (!(await wait(url, h))) log?.(`The node transactions go to hasn't reached block ${h} after 30 s; sending anyway.`);
          return target.submitTx(tx);
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as M;
