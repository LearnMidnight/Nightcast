/**
 * Caller-pays requests for a hosted MCP server (issue #56, docs/CALLER-PAYS.md).
 *
 * The server builds and proves the contract call `request(tag, seed, deadline, refundTo)` and hands it back
 * unsealed (proven, not yet bound). The caller's own wallet balances it, which adds the caller's NIGHT for the
 * request fee and DUST for the network fee, signs it and submits it. The fee goes from the caller to the
 * Nightcast contract in that one transaction; a missed request is refunded by the contract to the caller's
 * refund address. The server holds no wallet and spends nothing.
 *
 * This file has the parts that need no chain: each payer's requester secret, the check a caller runs on a
 * prepared transaction before signing it, the gate that keeps proving to a few at once, and a short cache so a
 * retried call costs no second proof. `prepared-tx.ts` reads a real transaction into the view checked here.
 */
import { createHmac } from 'node:crypto';

/** Domain tag for each payer's requester secret (changing it changes every caller-pays request id). */
const PAYER_DOMAIN = 'nightcast:mcp:payer:v1';

/**
 * The requester secret a hosted server proves a payer's requests with: HMAC-SHA256 of the payer's refund
 * address under the server's own requester secret.
 *
 * The request id is `requestId(contract, commitment(secret), tag, seed)`, so each refund address gets its own
 * ids: two callers asking with the same purpose and seed get two separate requests, and nobody can take a
 * caller's id by sending the same request first, unless they name the caller's own refund address (then any
 * refund goes to the caller anyway). The server's secret moves no money and changes nothing in the contract:
 * it only keeps payers' ids apart.
 */
export const payerSecret = (serverSecret: Uint8Array, refundTo: Uint8Array): Uint8Array => {
  if (serverSecret.length !== 32) throw new RangeError('the server requester secret must be 32 bytes');
  if (refundTo.length !== 32) throw new RangeError('a refund address is 32 bytes');
  const mac = createHmac('sha256', Buffer.from(serverSecret));
  mac.update(PAYER_DOMAIN);
  mac.update(Buffer.from(refundTo));
  return Uint8Array.from(mac.digest());
};

/** What a prepared request transaction holds, as read by `prepared-tx.ts`. */
export type PreparedView = {
  /** Ledger era and stage of the bytes ("Unbound": proven, not yet bound). */
  stage: string;
  /** Intent segment ids. */
  segments: number[];
  /** Every action in every intent. */
  actions: { kind: 'call' | 'deploy' | 'maintenance' | 'other'; address?: string; entryPoint?: string }[];
  /** Whether any intent already carries unshielded inputs or outputs, or DUST actions. */
  unshieldedOffers: number;
  dustActions: number;
  /** Zswap (shielded) offers, guaranteed and fallible. */
  shieldedOffers: number;
  /**
   * Token imbalances per segment, before fees: [segment, token tag, token type, amount]. Negative is a deficit,
   * what the balancing wallet must put in.
   */
  imbalances: { segment: number; tag: string; raw: string; amount: bigint }[];
  /** How many times each value asked about appears in the transaction's bytes, by its hex. */
  occurrences?: Record<string, number>;
};

export type PreparedExpectation = {
  /** The Nightcast contract the caller trusts (from its own copy of the deployment record). */
  contractAddress: string;
  /** NIGHT atoms the contract charges per request (from the same record). */
  requestFee: bigint;
  /** The raw type of unshielded NIGHT. */
  nightRaw: string;
  /**
   * The caller's refund address (32 bytes), when it is known: the call must carry it, as the address the
   * contract refunds a missed request to. Values in a contract call are written without their trailing zero
   * bytes, so the address is looked for in that form (`valueKey`).
   */
  refundTo?: Uint8Array;
  /** The caller's seed (32 bytes), when it is known: the call must carry it too. */
  seed?: Uint8Array;
};

/** A 32-byte value as a contract call's transcript writes it (trailing zero bytes left off), in hex. */
export const valueKey = (b: Uint8Array): string => {
  let end = b.length;
  while (end > 0 && b[end - 1] === 0) end -= 1;
  return Buffer.from(b.subarray(0, end)).toString('hex');
};

/** How many times `needle` appears in `hay` (overlapping matches counted). */
export const occurrencesOf = (hay: Uint8Array, needle: Uint8Array): number => {
  if (needle.length === 0 || needle.length > hay.length) return 0;
  let n = 0;
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    n += 1;
  }
  return n;
};

/**
 * What is wrong with a prepared transaction for this caller (empty when it is safe to balance and sign).
 *
 * It must be exactly one call of `request` on the expected contract and nothing else, and balancing it must
 * cost exactly the request fee in NIGHT (plus the network fee the wallet adds and shows). Anything more, a
 * second call, another contract, offers or outputs the server put in, is refused, because a wallet that
 * balances a transaction pays whatever it is short.
 */
export const judgePrepared = (v: PreparedView, e: PreparedExpectation): string[] => {
  const problems: string[] = [];
  const want = e.contractAddress.toLowerCase().replace(/^0x/, '');
  if (v.stage !== 'Unbound') problems.push(`it is a ${v.stage} transaction, not a proven, unsealed one`);
  if (v.segments.length !== 1) problems.push(`it has ${v.segments.length} intents, not 1`);
  if (v.actions.length !== 1) problems.push(`it has ${v.actions.length} actions, not 1`);
  for (const a of v.actions) {
    if (a.kind !== 'call') problems.push(`it has a ${a.kind} action`);
    else {
      if ((a.address ?? '').toLowerCase() !== want) problems.push(`it calls contract ${a.address}, not ${want}`);
      if (a.entryPoint !== 'request') problems.push(`it calls ${a.entryPoint ?? 'an unnamed circuit'}, not request`);
    }
  }
  if (v.unshieldedOffers > 0) problems.push('it already moves unshielded coins');
  if (v.dustActions > 0) problems.push('it already has DUST actions');
  if (v.shieldedOffers > 0) problems.push('it moves shielded coins');
  let night = 0n;
  for (const i of v.imbalances) {
    if (i.amount === 0n || i.tag === 'dust') continue;
    if (i.tag === 'unshielded' && i.raw === e.nightRaw && i.segment === 0) night += i.amount;
    else problems.push(`it is out of balance by ${i.amount} of ${i.tag} token ${i.raw.slice(0, 16)} in segment ${i.segment}`);
  }
  if (night !== -e.requestFee) problems.push(`it would take ${-night} NIGHT atoms from the wallet, not the request fee (${e.requestFee})`);
  if (e.refundTo) {
    // The refund address must be in the call. If the seed is the same bytes, it must be there twice, so the
    // seed can't stand in for it.
    const refund = valueKey(e.refundTo);
    const seen = v.occurrences?.[refund] ?? 0;
    const needed = e.seed && valueKey(e.seed) === refund ? 2 : 1;
    if (refund.length < 32) problems.push('the refund address is too short to look for (it is mostly zero bytes)');
    else if (seen < needed) problems.push('it does not refund a missed request to your refund address');
  }
  if (e.seed && valueKey(e.seed).length >= 32 && (v.occurrences?.[valueKey(e.seed)] ?? 0) < 1) problems.push('it is not a request with your seed');
  return problems;
};

/**
 * Runs proofs a few at a time, with a short queue: a caller beyond it is told the server is busy at once,
 * instead of waiting for minutes. Proving costs the server CPU only, never money.
 */
export class ProverGate {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly parallel: number,
    private readonly queue: number,
  ) {
    if (!Number.isInteger(parallel) || parallel < 1) throw new RangeError('parallel must be a whole number, at least 1');
    if (!Number.isInteger(queue) || queue < 0) throw new RangeError('queue must be a whole number, at least 0');
  }

  /** Proofs running and waiting. */
  load(): { running: number; waiting: number } {
    return { running: this.running, waiting: this.waiting.length };
  }

  /** Runs `job` when a slot is free; undefined at once when the queue is full. */
  async run<T>(job: () => Promise<T>): Promise<{ value: T } | undefined> {
    if (this.running >= this.parallel) {
      if (this.waiting.length >= this.queue) return undefined;
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running += 1;
    }
    try {
      return { value: await job() };
    } finally {
      const next = this.waiting.shift();
      if (next) next(); // the slot passes straight to the next one
      else this.running -= 1;
    }
  }
}

/** A small cache with a lifetime per entry and a size bound (oldest out first). */
export class TtlCache<V> {
  private readonly entries = new Map<string, { value: V; until: number }>();

  constructor(
    private readonly max: number,
    private readonly clock: () => number = Date.now,
  ) {}

  get(key: string): V | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (e.until <= this.clock()) {
      this.entries.delete(key);
      return undefined;
    }
    return e.value;
  }

  set(key: string, value: V, ttlMs: number): void {
    this.entries.delete(key);
    this.entries.set(key, { value, until: this.clock() + ttlMs });
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
  }

  get size(): number {
    return this.entries.size;
  }
}
