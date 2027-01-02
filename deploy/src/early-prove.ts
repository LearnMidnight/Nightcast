/**
 * Early proving (opt-in: NIGHTCAST_EARLY_PROVE_DIR=<dir>, set on both the request service and the oracle).
 *
 * A LunaSpin spin waits for two proofs one after the other: the request's, then the oracle's `fulfil`. The oracle
 * can't start its proof until it sees the request on chain, and the request spends 10 to 15 s travelling to a
 * block after it is proved. Measured on Preprod, 2 Jan 2027: 65 s from click to winner, of which the oracle's
 * answer took 15 to 20 s after it noticed the request.
 *
 * With this on, the request service writes a hint once its request is proved: the request id and the contract's
 * state as it will be once the request lands (`nextContractState` from building the request). The oracle proves
 * `fulfil` from that predicted state while the request travels. When the request shows on chain, the oracle checks
 * that the request entry and the oracle term it proved against are the ones on chain, then only balances (DUST)
 * and sends. If anything differs, or the early proof failed, it proves again the usual way.
 *
 * Why a proof from a predicted state holds: `fulfil(id)` reads only its own request entry and `oracleTerm` (and
 * increments `bondSlots`, which reads nothing back). Other spins changing the contract in between don't matter.
 * Nothing is booked before the check: DUST is only spent at balancing, after the request is seen, so a proof that
 * turns out not to be needed costs only proving time.
 *
 * A hint is only a suggestion. The oracle never sends anything the chain wouldn't accept from the usual path: the
 * request must be on chain, pending, under its key, and match what was proved.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ChargedState, ContractState, StateValue } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { SerializedContractState } from '@midnight-ntwrk/midnight-js/types';
import { ledgerVersionOfContractState } from '@midnight-ntwrk/midnight-js/utils';

type Env = Record<string, string | undefined>;

/** The hint folder shared by the request service and the oracle, if early proving is on. */
export const earlyProveDir = (env: Env = process.env): string | undefined => {
  const d = env.NIGHTCAST_EARLY_PROVE_DIR?.trim();
  return d ? d : undefined;
};

export type EarlyHint = {
  /** The contract the request is for. */
  contract: string;
  /** The request id, hex. */
  id: string;
  /** The contract's serialized state (ledger 9, data only) once the request lands, hex. */
  state: string;
  /** When the hint was written (ms since 1970). */
  at: number;
};

const HEX = /^[0-9a-f]+$/;
const fileOf = (dir: string, id: string) => join(dir, `${id}.json`);

/** Write a hint for the oracle: atomically (a temporary file renamed), so the oracle never reads half a hint. */
export const writeHint = (dir: string, hint: EarlyHint): void => {
  if (!HEX.test(hint.id) || hint.id.length !== 64) throw new Error(`not a request id: ${hint.id.slice(0, 80)}`);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${hint.id}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(hint), { mode: 0o644 });
  renameSync(tmp, fileOf(dir, hint.id));
};

/** Remove a hint (used, or no longer needed). */
export const dropHint = (dir: string, id: string): void => {
  try {
    unlinkSync(fileOf(dir, id));
  } catch {
    /* gone already */
  }
};

/**
 * The hints for `contract`, oldest first. Hints older than `maxAgeMs` (default 10 minutes), and files that aren't
 * hints, are removed.
 */
export const readHints = (dir: string, contract: string, o: { maxAgeMs?: number; now?: number } = {}): EarlyHint[] => {
  const maxAge = o.maxAgeMs ?? 10 * 60_000;
  const now = o.now ?? Date.now();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: EarlyHint[] = [];
  for (const name of names) {
    const path = join(dir, name);
    if (name.startsWith('.')) {
      // A temporary file left by a writer that died mid-write.
      try {
        if (now - statSync(path).mtimeMs > maxAge) unlinkSync(path);
      } catch {
        /* best effort */
      }
      continue;
    }
    if (!name.endsWith('.json')) continue;
    let h: EarlyHint | undefined;
    try {
      const v = JSON.parse(readFileSync(path, 'utf8')) as Partial<EarlyHint>;
      if (typeof v.id === 'string' && typeof v.contract === 'string' && typeof v.state === 'string' && typeof v.at === 'number'
        && HEX.test(v.id) && v.id.length === 64 && name === `${v.id}.json` && HEX.test(v.state)) h = v as EarlyHint;
    } catch {
      /* not a hint */
    }
    if (!h || now - h.at > maxAge) {
      try {
        unlinkSync(path);
      } catch {
        /* best effort */
      }
      continue;
    }
    if (h.contract === contract) out.push(h);
  }
  return out.sort((a, b) => a.at - b.at);
};

/** The hint's `state` from a call's `nextContractStateEncoded` (the contract's data once the call lands). */
export const stateHexOf = (nextContractStateEncoded: unknown): string => {
  const cs = new ContractState();
  cs.data = new ChargedState(StateValue.decode(nextContractStateEncoded as never));
  return Buffer.from(cs.serialize()).toString('hex');
};

/**
 * The contract state to prove against: the current state (with the contract's operations and keys) with the
 * hint's data in place of its own. Returns the ledger 9 state (for reading the ledger) and the serialized state
 * (for building the call).
 */
export const predictedState = (current: ContractState, stateHex: string): { state: ContractState; serialized: SerializedContractState } => {
  const data = ContractState.deserialize(Uint8Array.from(Buffer.from(stateHex, 'hex'))).data;
  const next = ContractState.deserialize(current.serialize());
  next.data = data;
  const bytes = next.serialize();
  return { state: next, serialized: SerializedContractState.fromBytes(ledgerVersionOfContractState(bytes), bytes) };
};

/**
 * A proof provider that hands back `proven` for `unprovenTx` (the very object that was proved early) and proves
 * anything else with `inner`. Everything else about `inner` (the eras it declares, say) is kept.
 */
export const withProvenTx = <P extends { proveTx(tx: never, config?: never): Promise<unknown> }>(inner: P, unprovenTx: unknown, proven: unknown): P =>
  new Proxy(inner, {
    get(target, prop) {
      if (prop === 'proveTx') {
        return (tx: unknown, config?: unknown) => (tx === unprovenTx ? Promise.resolve(proven) : target.proveTx(tx as never, config as never));
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });

/**
 * A proof provider that, once `proveTx` has proved a transaction, runs `after` (the request service writes its hint
 * there: the request is about to be balanced and sent, and the proof server is free for the oracle).
 */
export const afterProving = <P extends { proveTx(tx: never, config?: never): Promise<unknown> }>(inner: P, after: () => void): P =>
  new Proxy(inner, {
    get(target, prop) {
      if (prop === 'proveTx') {
        return async (tx: unknown, config?: unknown) => {
          const proven = await target.proveTx(tx as never, config as never);
          try {
            after();
          } catch {
            /* a hint that can't be written only means no early proof */
          }
          return proven;
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });

/** Stable text of a value (bigints and bytes included), to compare a request entry with the one proved against. */
export const sameValue = (a: unknown, b: unknown): boolean => {
  const text = (v: unknown) =>
    JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `n${x}` : x instanceof Uint8Array ? `x${Buffer.from(x).toString('hex')}` : x));
  return text(a) === text(b);
};

export type EarlyProof = {
  id: string;
  /** What was proved against: the request entry and the oracle term. */
  request: unknown;
  oracleTerm: unknown;
  /** The built call (its `private.unprovenTx` is what was proved) and the proof. */
  built: unknown;
  proven: unknown;
};

/**
 * Keeps at most one early proof going at a time, and the finished ones by request id.
 *
 * `prove(hint)` builds and proves `fulfil` from a hint, or returns undefined when the hint isn't for this oracle.
 * `take(id)` gives the early proof for a request once it is needed (waiting for one still being made, at most
 * `waitMs`), or undefined; a failed early proof counts as none.
 */
export const earlyProofs = (o: {
  prove: (hint: EarlyHint) => Promise<EarlyProof | undefined>;
  log?: (m: string) => void;
  now?: () => number;
  keepMs?: number;
}) => {
  const now = o.now ?? Date.now;
  const keepMs = o.keepMs ?? 10 * 60_000;
  const done = new Map<string, { proof: EarlyProof; at: number }>();
  const tried = new Map<string, number>();
  let running: { id: string; p: Promise<EarlyProof | undefined> } | undefined;

  const tidy = () => {
    for (const [id, v] of done) if (now() - v.at > keepMs) done.delete(id);
    for (const [id, at] of tried) if (now() - at > keepMs) tried.delete(id);
  };

  return {
    /** Start proving the oldest hint not tried yet, if no early proof is being made. */
    offer(hints: EarlyHint[]): void {
      tidy();
      if (!running) {
        const h = hints.find((x) => !tried.has(x.id));
        if (h) {
          tried.set(h.id, now());
          const t = now();
          o.log?.(`proving the answer to ${h.id} early, while the request travels`);
          const p = o.prove(h).then(
            (proof) => {
              if (proof) {
                done.set(h.id, { proof, at: now() });
                o.log?.(`  early proof for ${h.id} ready (${Math.round((now() - t) / 1000)} s)`);
              }
              return proof;
            },
            (err: unknown) => {
              o.log?.(`  early proof for ${h.id} failed, so it will be proved the usual way: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
              return undefined;
            },
          );
          running = { id: h.id, p };
          void p.finally(() => {
            if (running?.p === p) running = undefined;
          });
        }
      }
    },
    /** Whether an early proof is being made. */
    busy: () => running !== undefined,
    async take(id: string, waitMs = 30_000): Promise<EarlyProof | undefined> {
      const r = running;
      if (r && r.id === id) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([r.p, new Promise((res) => (timer = setTimeout(res, waitMs)))]);
        if (timer) clearTimeout(timer);
      }
      const v = done.get(id);
      done.delete(id);
      return v?.proof;
    },
    /** Forget a request (answered, expired or gone). */
    forget(id: string) {
      done.delete(id);
    },
  };
};
