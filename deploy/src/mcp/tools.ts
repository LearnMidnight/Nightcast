/**
 * Nightcast's MCP tools: verifiable randomness for AI agents (issue #39).
 *
 *   nightcast_about            what Nightcast is, and how to make a draw fair
 *   nightcast_list_fingerprint the fingerprint of a list, to fix it before the draw
 *   nightcast_request_random   ask the oracle for a random value (needs this server's wallet)
 *   nightcast_check_request    a request's status, its answer, and the checks anyone can run
 *   nightcast_derive           turn an answer into a number, a winner, an order, dice...
 *
 * The chain is behind `RandomnessBackend`, so the tools run the same against
 * Preprod (backend.ts) and the in-memory simulator (the tests).
 */
import { webcrypto } from 'node:crypto';
import { type Request, Status } from '@nightcast/contract';
import { listCommitment, pick, pickMany, randomInt, randomWords, rollDice, shuffle, weightedPick } from '@nightcast/sdk';
import type { Check } from '../verify.js';
import { ProverGate, TtlCache } from './caller-pays.js';
import type { CallContext, Tool, ToolText } from './rpc.js';

/** A request built and proven for the caller's wallet to pay and send (caller-pays, docs/CALLER-PAYS.md). */
export type Prepared = { era: string; bytes: Uint8Array };

export const MCP_VERSION = '0.1.0';

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const fromHex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, 'hex'));

/** A 32-byte tag from text: UTF-8, zero-padded (the same as `./nightcast request --tag`). */
export const tagOf = (text: string): Uint8Array => {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 32) throw new RangeError(`purpose is ${bytes.length} bytes; at most 32 (UTF-8)`);
  const out = new Uint8Array(32);
  out.set(bytes);
  return out;
};

export interface RandomnessBackend {
  network: string;
  contractAddress: string;
  /** Request windows allowed by the contract, in seconds. */
  minWindow: number;
  maxWindow: number;
  /** What each request pays the oracle, and how much of its bond each sets aside (NIGHT atoms; 0 for v0 contracts). */
  requestFee?: bigint;
  collateralPerRequest?: bigint;
  /** Whether this server can make requests (it has a wallet and a requester secret, or prepares them for callers to pay). */
  canRequest: boolean;
  /**
   * Who pays for a request. "server": this server's own wallet sends it (on your own computer, over stdio).
   * "caller": the server builds and proves it, and each caller's own wallet pays the fee and sends it
   * (a hosted server, docs/CALLER-PAYS.md). Default "server".
   */
  payment?: 'server' | 'caller';
  /** Caller-pays: a refund address (`mn_addr_...` of this network) as its 32 bytes; throws with the reason when it isn't one. */
  refundAddress?(text: string): Uint8Array;
  /** Caller-pays: the id the request will have when paid with this refund address. */
  idForPayer?(refundTo: Uint8Array, tag: Uint8Array, seed: Uint8Array): Uint8Array;
  /** Caller-pays: build and prove the request, valid for `ttlSeconds`, for the caller's wallet to balance and send. */
  prepare?(call: { tag: Uint8Array; seed: Uint8Array; deadline: bigint; refundTo: Uint8Array }, ttlSeconds: number): Promise<Prepared>;
  /** Why requests can't be made just now (the wallet is still opening, say), or undefined when they can. */
  notReady?(): string | undefined;
  /** The id a request with this tag and seed will have (it depends only on the contract, this server's requester, tag and seed). */
  idFor(tag: Uint8Array, seed: Uint8Array): Uint8Array;
  /** Submit a request; resolves once it's on chain. */
  submit(tag: Uint8Array, seed: Uint8Array, deadline: bigint): Promise<{ txId: string }>;
  /**
   * Runs each submit: how many may be in flight at once (mcp/gate.ts, NIGHTCAST_MCP_PARALLEL). Without it
   * the tools send one at a time, so one wallet never spends the same coins twice.
   */
  schedule?<T>(job: () => Promise<T>): Promise<T>;
  /** The request as the chain has it, and the public checks of it (with tag and seed, the id check too). */
  read(id: Uint8Array, inputs?: { tag: Uint8Array; seed: Uint8Array }): Promise<{ request: Request | undefined; checks: Check[] }>;
  /** Seconds since the epoch. */
  now(): number;
  /** How many times the contract's state has been read from the chain (shown on /health). */
  stateReads?: () => number;
}

export type Limits = {
  /** Requests one client may make in an hour, paid by this server's wallet (default 6). */
  requestsPerClientHour: number;
  /** Requests this server's wallet makes in a day, all clients together (default 200). */
  requestsPerDay: number;
  /** How long request_random waits for its transaction before answering "submitting" (default 40 s). */
  answerWithinMs: number;
  /** Caller-pays: requests one client may have prepared in an hour (default 30). A retry within the minute is free. */
  preparesPerClientHour: number;
  /** Caller-pays: proofs made at once (default 2). */
  proofsAtOnce: number;
  /** Caller-pays: prepares waiting for a proof slot before others are told the server is busy (default 8). */
  proofQueue: number;
  /** Caller-pays: the longest a prepared request stays valid, in seconds (default 3600). */
  preparedTtlSecs: number;
};

export const DEFAULT_LIMITS: Limits = {
  requestsPerClientHour: 6,
  requestsPerDay: 200,
  answerWithinMs: 40_000,
  preparesPerClientHour: 30,
  proofsAtOnce: 2,
  proofQueue: 8,
  preparedTtlSecs: 3600,
};

export const INSTRUCTIONS =
  'Nightcast gives verifiable random values on Midnight (currently the Preprod test network). ' +
  'Use it when a choice must be provably fair: a raffle winner, a random reviewer or juror, a spot-check sample, dice or a loot drop. ' +
  'For a fair draw: fix the list first (nightcast_list_fingerprint), publish the list and the request id before the answer exists, ' +
  'then request with the fingerprint as the seed (nightcast_request_random). The oracle answers in about 1-3 minutes: ' +
  'poll nightcast_check_request, then turn the answer into the result with nightcast_derive. Anyone can repeat every step. ' +
  'Outputs are public: never put secrets in a purpose or seed.';

type Pending = { state: 'submitting' } | { state: 'submitted'; txId: string } | { state: 'failed'; reason: string };

/** Sliding-window counters for the request limits, holding at most `max` keys (least recently used out first). */
export class Counter {
  private readonly times = new Map<string, number[]>();
  constructor(private readonly max = 10_000) {}
  count(key: string, windowMs: number, now: number): number {
    const kept = (this.times.get(key) ?? []).filter((t) => t > now - windowMs);
    this.times.delete(key);
    if (kept.length > 0) this.times.set(key, kept);
    return kept.length;
  }
  add(key: string, now: number): void {
    const list = this.times.get(key) ?? [];
    list.push(now);
    this.times.delete(key);
    this.times.set(key, list);
    while (this.times.size > this.max) this.times.delete(this.times.keys().next().value!);
  }
  /** Takes back one `add` made at `at` (a reservation that came to nothing). */
  undo(key: string, at: number): void {
    const list = this.times.get(key);
    const i = list?.lastIndexOf(at) ?? -1;
    if (list && i >= 0) list.splice(i, 1);
  }
  get size(): number {
    return this.times.size;
  }
}

const str = (v: unknown, name: string, max = 1000): string => {
  if (typeof v !== 'string') throw new RangeError(`${name} must be text`);
  if (v.length > max) throw new RangeError(`${name} is too long`);
  return v;
};
const int = (v: unknown, name: string, dflt?: number): number => {
  if (v === undefined && dflt !== undefined) return dflt;
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new RangeError(`${name} must be a whole number`);
  return v;
};
const hex64 = (v: unknown, name: string): Uint8Array => {
  const h = str(v, name, 70).trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(h)) throw new RangeError(`${name} must be 64 hex characters`);
  return fromHex(h);
};
const items = (v: unknown, name = 'items'): string[] => {
  if (!Array.isArray(v) || v.length === 0) throw new RangeError(`${name} must be a non-empty list`);
  if (v.length > 10_000) throw new RangeError(`${name} has more than 10,000 entries`);
  return v.map((x, i) => str(typeof x === 'number' ? String(x) : x, `${name}[${i}]`, 500));
};

const STATUS = ['pending', 'fulfilled', 'expired'];
const night = (atoms: bigint): string => {
  const frac = (atoms % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `${atoms / 1_000_000n}${frac ? `.${frac}` : ''}`;
};
const iso = (secs: bigint | number) => new Date(Number(secs) * 1000).toISOString();
const formatChecks = (checks: Check[]) => checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'}  ${c.name}: ${c.detail}`).join('\n');

const ok = (lines: (string | false | undefined)[]): ToolText => ({ text: lines.filter((l): l is string => typeof l === 'string').join('\n') });
const no = (text: string): ToolText => ({ text, isError: true });

export const nightcastTools = (backend: RandomnessBackend, limits: Partial<Limits> = {}, clock: () => number = Date.now): Tool[] => {
  const L = { ...DEFAULT_LIMITS, ...limits };
  const pending = new Map<string, Pending>();
  const counter = new Counter();
  const callerPays = backend.payment === 'caller';
  if (callerPays && (!backend.prepare || !backend.refundAddress || !backend.idForPayer)) throw new Error('a caller-pays backend needs prepare, refundAddress and idForPayer');
  const prover = new ProverGate(L.proofsAtOnce, L.proofQueue);
  /** Caller-pays: prepared requests by id and deadline, so a retry within the minute costs no second proof. */
  const prepared = new TtlCache<Prepared>(256, clock);
  // One request at a time unless the backend schedules its own sends: one wallet must not spend the same coins twice.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const run = queue.then(f, f);
    queue = run.catch(() => undefined);
    return run;
  };

  const about: Tool = {
    name: 'nightcast_about',
    title: 'About Nightcast',
    description: 'What Nightcast is, how a request works, how to make a draw provably fair, and its limits. Read it before the first request.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async () =>
      ok([
        `Nightcast: verifiable random values on Midnight (${backend.network}, contract ${backend.contractAddress}).`,
        '',
        'How it works: a request fixes an input (from its purpose and seed). The oracle answers with a value only its secret key can produce, ' +
          "and the network checks a zero-knowledge proof that the answer is the one value fixed by the input and the oracle's published key. " +
          'So the oracle cannot choose the answer; it can only refuse to answer before the deadline (then the request expires, publicly).',
        '',
        'A fair draw, step by step:',
        '1. Fix the list of entries. nightcast_list_fingerprint gives its fingerprint.',
        callerPays
          ? '2. nightcast_request_random with a purpose (e.g. "raffle-2026-11-06"), the fingerprint as the seed and your refund address; your wallet pays and sends the transaction it returns. Publish the list and the request id now, before the answer exists.'
          : '2. nightcast_request_random with a purpose (e.g. "raffle-2026-11-06") and the fingerprint as the seed. Publish the list and the request id now, before the answer exists.',
        '3. Poll nightcast_check_request with the id until it is fulfilled (usually 1-3 minutes).',
        '4. nightcast_derive with the output, kind "pick" (or pick_many, shuffle...) and the same list, in the same order.',
        'Anyone can repeat steps 3 and 4 and get the same winner; the id check (with purpose and seed) shows the list was fixed first.',
        '',
        'Limits:',
        `- ${backend.network === 'preprod' || backend.network === 'preview' ? 'This is a test network: the values are real randomness, but nothing here has money value. ' : ''}Unaudited.`,
        '- Outputs, purposes and seeds are public. Never put secrets in them.',
        '- One answer decides one thing. For another decision, make another request (or use "from" in nightcast_derive).',
        (backend.requestFee ?? 0n) > 0n || (backend.collateralPerRequest ?? 0n) > 0n
          ? `- Each request pays the oracle ${night(backend.requestFee ?? 0n)} NIGHT, and sets aside ${night(backend.collateralPerRequest ?? 0n)} NIGHT of the oracle's bond. ` +
            "If the oracle doesn't answer in time, both go to the request's refund address once anyone marks it expired. A request is refused when the oracle's bond is too small."
          : '- Requests are free on this deployment, and the oracle has no bond at stake.',
        callerPays
          ? `- You pay for your own requests: nightcast_request_random prepares the transaction and your Midnight wallet pays the fee and sends it. ` +
            `This server holds no wallet. At most ${L.preparesPerClientHour} prepared requests an hour for you.`
          : backend.canRequest
            ? `- This server makes requests from its own wallet: at most ${L.requestsPerClientHour} an hour for you, ${L.requestsPerDay} a day in all.`
            : '- This server has no wallet, so it cannot make requests; it can still check requests and derive results.',
        '',
        'More: https://github.com/LearnMidnight/Nightcast/blob/main/docs/GUIDE.md',
      ]),
  };

  const fingerprint: Tool = {
    name: 'nightcast_list_fingerprint',
    title: 'Fingerprint a list',
    description:
      'The fingerprint of a list of entries (names, ids...), in order: use it as the seed of a request so the answer is bound to this exact list. Same list, same order, same fingerprint, on any machine.',
    inputSchema: {
      type: 'object',
      properties: { items: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10000, description: 'The entries, in the order they will be drawn from.' } },
      required: ['items'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (a) => {
      const list = items(a.items);
      return ok([`fingerprint: ${listCommitment(list)}`, `entries: ${list.length}`, 'Pass it as the seed of nightcast_request_random, and publish the list in this order.']);
    },
  };

  const request: Tool = {
    name: 'nightcast_request_random',
    title: 'Request a random value',
    description:
      'Ask the Nightcast oracle for a random value, bound to a purpose and a seed (for a fair draw, the list fingerprint). ' +
      'Returns the request id at once (it is fixed by purpose and seed); the transaction takes up to a minute, the answer 1-3 minutes more. ' +
      'Then call nightcast_check_request. Purpose and seed are public.',
    inputSchema: {
      type: 'object',
      properties: {
        purpose: { type: 'string', maxLength: 32, description: 'What the value is for, at most 32 bytes, e.g. "raffle-2026-11-06". Public.' },
        seed: { type: 'string', pattern: '^(0x)?[0-9a-fA-F]{64}$', description: 'Optional 64 hex characters: a list fingerprint, or any value you fixed in advance. Random if left out. Public.' },
        deadline_minutes: { type: 'integer', minimum: 5, maximum: 1440, description: 'How long the oracle has to answer (default 30). After it, anyone can mark the request expired.' },
      },
      required: ['purpose'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    run: async (a, ctx: CallContext) => {
      if (!backend.canRequest) return no('This server has no wallet, so it cannot make requests. Run your own (`./nightcast mcp --wallet ... --requester ...`) or use a server that has one.');
      const waitFor = backend.notReady?.();
      if (waitFor) return no(`Not ready to make requests yet: ${waitFor}. Try again in a few minutes.`);
      const purpose = str(a.purpose, 'purpose', 200);
      const tag = tagOf(purpose);
      const seed = a.seed === undefined ? webcrypto.getRandomValues(new Uint8Array(32)) : hex64(a.seed, 'seed');
      const minutes = int(a.deadline_minutes, 'deadline_minutes', 30);
      const secs = Math.max(backend.minWindow + 120, Math.min(backend.maxWindow - 60, minutes * 60));
      const id = backend.idFor(tag, seed);
      const idHex = hex(id);
      const ref = `purpose "${purpose}", seed ${hex(seed)}`;

      // Already asked (by anyone using this server): the same id, the same answer.
      const known = pending.get(idHex);
      if (known && known.state !== 'failed') return ok([`Already requested: id ${idHex} (${ref}).`, 'Call nightcast_check_request with this id.']);
      const existing = (await backend.read(id)).request;
      if (existing) return ok([`Already on chain: id ${idHex} (${ref}), ${STATUS[existing.status]}.`, 'Call nightcast_check_request with this id.']);

      const now = clock();
      if (counter.count(`client:${ctx.client}`, 3_600_000, now) >= L.requestsPerClientHour) return no(`Limit reached: ${L.requestsPerClientHour} requests an hour. Try again later.`);
      if (counter.count('all', 86_400_000, now) >= L.requestsPerDay) return no(`This server has made its ${L.requestsPerDay} requests for today. Try again tomorrow.`);
      counter.add(`client:${ctx.client}`, now);
      counter.add('all', now);

      const deadline = BigInt(Math.floor(backend.now()) + secs);
      pending.set(idHex, { state: 'submitting' });
      const send = backend.schedule ? <T>(job: () => Promise<T>) => backend.schedule!(job) : serial;
      const done = send(() => backend.submit(tag, seed, deadline)).then(
        (r) => {
          pending.set(idHex, { state: 'submitted', txId: r.txId });
          return r;
        },
        (err: unknown) => {
          pending.set(idHex, { state: 'failed', reason: err instanceof Error ? err.message : String(err) });
          throw err;
        },
      );
      done.catch(() => undefined);
      const header = [
        `request id: ${idHex}`,
        `purpose: ${purpose}`,
        `seed: ${hex(seed)}`,
        `deadline: ${iso(deadline)}`,
      ];
      const waited = await Promise.race([done.then((r) => r, (e: unknown) => e as Error), new Promise<'later'>((r) => setTimeout(() => r('later'), L.answerWithinMs).unref?.())]);
      if (waited === 'later') return ok([...header, '', 'Submitting (it can take a minute). Publish the id now if this is a fair draw; then call nightcast_check_request in a minute or two.']);
      if (waited instanceof Error) return no([...header, '', `The request was not made: ${waited.message}`].join('\n'));
      return ok([...header, `transaction: ${waited.txId}`, '', 'On chain. The oracle usually answers within 1-3 minutes: call nightcast_check_request with the id.']);
    },
  };

  const callerRequest: Tool = {
    name: 'nightcast_request_random',
    title: 'Prepare a random-value request for your wallet to pay',
    description:
      'Prepare a request to the Nightcast oracle for a random value, bound to a purpose and a seed (for a fair draw, the list fingerprint). ' +
      'You pay the request fee yourself: this returns the request id and a proven, unsealed transaction, which your own Midnight wallet ' +
      'balances (adding the fee in NIGHT and the network fee in DUST), signs and submits. This server pays nothing and holds no wallet. ' +
      'If the oracle misses the deadline, the contract refunds the fee to your refund address. Then call nightcast_check_request. Purpose and seed are public.',
    inputSchema: {
      type: 'object',
      properties: {
        purpose: { type: 'string', maxLength: 32, description: 'What the value is for, at most 32 bytes, e.g. "raffle-2026-11-06". Public.' },
        refund_address: { type: 'string', maxLength: 200, description: 'Your unshielded address on this network (mn_addr_...): the fee comes back here if the oracle misses the deadline. Usually the wallet that pays.' },
        seed: { type: 'string', pattern: '^(0x)?[0-9a-fA-F]{64}$', description: 'Optional 64 hex characters: a list fingerprint, or any value you fixed in advance. Random if left out. Public.' },
        deadline_minutes: { type: 'integer', minimum: 5, maximum: 1440, description: 'How long the oracle has to answer (default 30). After it, anyone can mark the request expired, which refunds you.' },
      },
      required: ['purpose', 'refund_address'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    run: async (a, ctx: CallContext) => {
      const waitFor = backend.notReady?.();
      if (waitFor) return no(`Not ready to prepare requests yet: ${waitFor}. Try again in a few minutes.`);
      const purpose = str(a.purpose, 'purpose', 200);
      const tag = tagOf(purpose);
      let refundTo: Uint8Array;
      let refundText: string;
      try {
        refundText = str(a.refund_address, 'refund_address', 200).trim();
        refundTo = backend.refundAddress!(refundText);
      } catch (err) {
        return no(`refund_address must be your unshielded address on ${backend.network} (mn_addr_...): ${err instanceof Error ? err.message : String(err)}`);
      }
      const seed = a.seed === undefined ? webcrypto.getRandomValues(new Uint8Array(32)) : hex64(a.seed, 'seed');
      const minutes = int(a.deadline_minutes, 'deadline_minutes', 30);
      const secs = Math.max(backend.minWindow + 120, Math.min(backend.maxWindow - 60, minutes * 60));
      const id = backend.idForPayer!(refundTo, tag, seed);
      const idHex = hex(id);
      const ref = `purpose "${purpose}", seed ${hex(seed)}`;

      const existing = (await backend.read(id)).request;
      if (existing) return ok([`Already on chain: id ${idHex} (${ref}), ${STATUS[existing.status]}.`, 'Call nightcast_check_request with this id.']);

      // The deadline is rounded down to the minute, so the same call within the minute gets the same transaction.
      const nowSecs = Math.floor(backend.now());
      const deadlineSecs = Math.floor((nowSecs + secs) / 60) * 60;
      const deadline = BigInt(deadlineSecs);
      // The contract takes the request only while the oracle still has more than minWindow left.
      const lastSecs = deadlineSecs - backend.minWindow - 30;
      const ttlSecs = Math.max(60, Math.min(L.preparedTtlSecs, lastSecs - nowSecs));
      const submitBy = Math.min(nowSecs + ttlSecs, lastSecs);
      const key = `${idHex}:${deadlineSecs}`;

      let tx = prepared.get(key);
      if (!tx) {
        const now = clock();
        if (counter.count(`prepare:${ctx.client}`, 3_600_000, now) >= L.preparesPerClientHour) {
          return no(`Limit reached: ${L.preparesPerClientHour} prepared requests an hour. Try again later, or run your own server (./nightcast mcp with your wallet).`);
        }
        // Counted before proving, so calls sent at once can't all pass the limit; taken back if nothing is made.
        counter.add(`prepare:${ctx.client}`, now);
        let made: { value: Prepared } | undefined;
        try {
          made = await prover.run(() => backend.prepare!({ tag, seed, deadline, refundTo }, ttlSecs));
        } catch (err) {
          counter.undo(`prepare:${ctx.client}`, now);
          return no(`The request could not be prepared: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (!made) {
          counter.undo(`prepare:${ctx.client}`, now);
          return no('Busy: other requests are being proven. Try again in a minute.');
        }
        tx = made.value;
        prepared.set(key, tx, 60_000);
      }
      const fee = backend.requestFee ?? 0n;
      const txHex = hex(tx.bytes);
      return ok([
        `request id: ${idHex}`,
        `purpose: ${purpose}`,
        `seed: ${hex(seed)}`,
        `deadline: ${iso(deadline)}`,
        `fee: ${night(fee)} NIGHT, paid by your wallet to the Nightcast contract ${backend.contractAddress}` +
          ((backend.collateralPerRequest ?? 0n) > 0n ? `; if the oracle misses the deadline, the fee and ${night(backend.collateralPerRequest ?? 0n)} NIGHT of its bond go to your refund address` : '; refunded to your refund address if the oracle misses the deadline'),
        `submit before: ${iso(submitBy)}`,
        `ledger era: ${tx.era}`,
        '',
        'Nothing is on chain yet. Your wallet pays and sends it:',
        '- A wallet with the Midnight DApp connector (Lace): balanceUnsealedTransaction(<transaction>), then submitTransaction(<the tx it returns>).',
        `- The command line: ./nightcast pay --network ${backend.network} --wallet <your wallet file> --era ${tx.era} --seed ${hex(seed)} --refund-to ${refundText} --tx <transaction> (it checks the transaction first).`,
        `Before signing, check it: one call of "request" on contract ${backend.contractAddress}, costing exactly ${night(fee)} NIGHT plus the network fee, ` +
          'refunding a miss to your refund address, with your seed, and nothing else. Use the contract address and fee from your own copy of the deployment record, not from this server.',
        'Publish the id now if this is a fair draw; once your wallet has sent it, call nightcast_check_request with the id.',
        '',
        'transaction (proven, unsealed, hex):',
        txHex,
      ]);
    },
  };

  const check: Tool = {
    name: 'nightcast_check_request',
    title: 'Check a request',
    description:
      "A request's status (pending, fulfilled, expired) and, once fulfilled, its output (64 hex characters), with the checks anyone can run from public data. " +
      'Give purpose and seed as well to check the id is the one asked for (that the list was fixed first).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', pattern: '^(0x)?[0-9a-fA-F]{64}$', description: 'The request id.' },
        purpose: { type: 'string', maxLength: 32, description: 'Optional: the purpose it was requested with.' },
        seed: { type: 'string', pattern: '^(0x)?[0-9a-fA-F]{64}$', description: 'Optional: the seed it was requested with (needs purpose).' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: async (a) => {
      const id = hex64(a.id, 'id');
      const idHex = hex(id);
      if ((a.seed === undefined) !== (a.purpose === undefined)) return no('Give purpose and seed together (or neither).');
      const inputs = a.seed === undefined ? undefined : { tag: tagOf(str(a.purpose, 'purpose', 200)), seed: hex64(a.seed, 'seed') };
      const { request: r, checks } = await backend.read(id, inputs);
      const local = pending.get(idHex);
      if (!r) {
        if (local?.state === 'submitting') return ok([`request ${idHex}: still being submitted by this server. Check again in a minute.`]);
        if (local?.state === 'failed') return no(`request ${idHex} was not made: ${local.reason}`);
        if (local?.state === 'submitted') return ok([`request ${idHex}: submitted (transaction ${local.txId}); the indexer hasn't shown it yet. Check again in a minute.`]);
        if (callerPays) {
          return no(
            `No request ${idHex} on ${backend.network} (contract ${backend.contractAddress}) yet. ` +
              'A prepared request exists only once your wallet has sent it; if it just did, check again in a minute (the indexer can be behind).',
          );
        }
        return no(`No request ${idHex} on ${backend.network} (contract ${backend.contractAddress}).`);
      }
      const status = STATUS[r.status] ?? String(r.status);
      const lines: (string | false)[] = [`request ${idHex}`, `status: ${status}`, `deadline: ${iso(r.deadline)}`];
      const fee = (r as { fee?: bigint }).fee ?? 0n;
      const collateral = (r as { collateral?: bigint }).collateral ?? 0n;
      if (fee > 0n || collateral > 0n) {
        lines.push(`fee ${night(fee)} NIGHT, oracle collateral ${night(collateral)} NIGHT: ${r.status === Status.expired ? 'both paid to the refund address' : r.status === Status.fulfilled ? 'fee paid to the oracle, collateral back in its bond' : 'paid to the refund address if it expires'}`);
      }
      if (r.status === Status.fulfilled) {
        lines.push(`output: ${hex(r.output)}`, '', 'Turn it into the result with nightcast_derive (same list, same order).');
      } else if (r.status === Status.pending) {
        const left = Number(r.deadline) - backend.now();
        lines.push(left > 0 ? `Waiting for the oracle (${Math.ceil(left / 60)} minute(s) before the deadline). Check again in a minute.` : 'The deadline has passed without an answer: the request can be marked expired. Treat the draw as void and run it again with a new request.');
      } else {
        lines.push('The oracle did not answer in time. Treat the draw as void and run it again with a new request; never re-roll an answered one.');
      }
      lines.push('', 'Checks from public data:', formatChecks(checks));
      if (!inputs) lines.push('(Give purpose and seed as well to check the id is the request that was asked for.)');
      return { text: lines.filter((l): l is string => typeof l === 'string').join('\n'), isError: checks.some((c) => !c.ok) };
    },
  };

  const derive: Tool = {
    name: 'nightcast_derive',
    title: 'Turn an answer into a result',
    description:
      'Turn a fulfilled output into a result, the same way on any machine: an integer in a range, one or several winners from a list, a shuffled order, dice, a weighted pick, or raw words. ' +
      'Deterministic: anyone with the output and the same inputs gets the same result. One output decides one thing; use "from" to take a separate result from the same output.',
    inputSchema: {
      type: 'object',
      properties: {
        output: { type: 'string', pattern: '^(0x)?[0-9a-fA-F]{64}$', description: 'The fulfilled output, 64 hex characters.' },
        kind: { type: 'string', enum: ['integer', 'pick', 'pick_many', 'shuffle', 'dice', 'weighted', 'words'], description: 'What to derive.' },
        min: { type: 'integer', description: 'integer: smallest value (included).' },
        max: { type: 'integer', description: 'integer: largest value (included).' },
        items: { type: 'array', items: { type: 'string' }, description: 'pick, pick_many, shuffle: the entries, in the published order.' },
        count: { type: 'integer', minimum: 1, description: 'pick_many: how many winners; dice: how many dice; words: how many words.' },
        sides: { type: 'integer', minimum: 2, description: 'dice: sides on each die (default 6).' },
        weights: {
          type: 'array',
          items: { type: 'object', properties: { item: { type: 'string' }, weight: { type: 'integer', minimum: 1 } }, required: ['item', 'weight'] },
          description: 'weighted: entries with whole-number weights, in the published order.',
        },
        from: { type: 'integer', minimum: 0, description: 'Start at this word of the output (default 0), for a separate result from the same output.' },
      },
      required: ['output', 'kind'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (a) => {
      const output = hex64(a.output, 'output');
      const opts = { from: int(a.from, 'from', 0) };
      const kind = str(a.kind, 'kind', 20);
      switch (kind) {
        case 'integer': {
          const min = int(a.min, 'min');
          const max = int(a.max, 'max');
          return ok([`${randomInt(output, min, max, opts)}`, `(an integer from ${min} to ${max}, both included)`]);
        }
        case 'pick':
          return ok([pick(output, items(a.items), opts)]);
        case 'pick_many': {
          const list = items(a.items);
          const n = int(a.count, 'count');
          if (n > list.length) return no(`count (${n}) is more than the ${list.length} entries`);
          return ok(pickMany(output, list, n, opts).map((x, i) => `${i + 1}. ${x}`));
        }
        case 'shuffle':
          return ok(shuffle(output, items(a.items), opts).map((x, i) => `${i + 1}. ${x}`));
        case 'dice': {
          const n = int(a.count, 'count', 1);
          const sides = int(a.sides, 'sides', 6);
          if (n < 1 || n > 1000) return no('count must be 1-1000');
          return ok([rollDice(output, n, sides, opts).join(' '), `(${n} d${sides})`]);
        }
        case 'weighted': {
          if (!Array.isArray(a.weights) || a.weights.length === 0) return no('weights must be a non-empty list of { item, weight }');
          const w = (a.weights as unknown[]).map((x, i) => {
            const e = x as { item?: unknown; weight?: unknown };
            return [str(e.item, `weights[${i}].item`, 500), int(e.weight, `weights[${i}].weight`)] as const;
          });
          return ok([weightedPick(output, w, opts)]);
        }
        case 'words': {
          const n = int(a.count, 'count', 1);
          if (n < 1 || n > 256) return no('count must be 1-256');
          return ok(randomWords(output, opts.from + n).slice(opts.from).map((w, i) => `${opts.from + i}: ${hex(w)}`));
        }
        default:
          return no(`unknown kind ${kind}`);
      }
    },
  };

  return [about, fingerprint, callerPays ? callerRequest : request, check, derive];
};
