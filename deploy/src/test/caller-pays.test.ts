/**
 * Caller-pays on a hosted MCP server (issue #56, docs/CALLER-PAYS.md): the parts that need no chain.
 * Each payer's requester secret, the check a wallet runs on a prepared transaction before signing it,
 * the prover gate, the retry cache, the bounded client counters, and how the client of a call is told.
 */
import { describe, expect, it } from 'vitest';
import { judgePrepared, occurrencesOf, payerSecret, type PreparedView, ProverGate, TtlCache, valueKey } from '../mcp/caller-pays.js';
import { clientKey, clientOf, privateHttp } from '../mcp/http.js';

const bytes = (n: number) => new Uint8Array(32).fill(n);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

describe("each payer's requester secret", () => {
  it('is fixed for a server and refund address, and differs between refund addresses and servers', () => {
    const a = payerSecret(bytes(1), bytes(7));
    expect(a).toHaveLength(32);
    expect(hex(payerSecret(bytes(1), bytes(7)))).toBe(hex(a));
    expect(hex(payerSecret(bytes(1), bytes(8)))).not.toBe(hex(a));
    expect(hex(payerSecret(bytes(2), bytes(7)))).not.toBe(hex(a));
    // Never the server's own secret, nor the address.
    expect(hex(a)).not.toBe(hex(bytes(1)));
    expect(hex(a)).not.toBe(hex(bytes(7)));
  });

  it('refuses keys of the wrong length', () => {
    expect(() => payerSecret(new Uint8Array(31), bytes(7))).toThrow(/32 bytes/);
    expect(() => payerSecret(bytes(1), new Uint8Array(33))).toThrow(/32 bytes/);
  });
});

describe('checking a prepared request before signing it', () => {
  const CONTRACT = 'ab'.repeat(32);
  const NIGHT = '00'.repeat(32);
  const expectation = { contractAddress: CONTRACT, requestFee: 100_000n, nightRaw: NIGHT };
  const good = (): PreparedView => ({
    stage: 'Unbound',
    segments: [1],
    actions: [{ kind: 'call', address: CONTRACT, entryPoint: 'request' }],
    unshieldedOffers: 0,
    dustActions: 0,
    shieldedOffers: 0,
    imbalances: [{ segment: 0, tag: 'unshielded', raw: NIGHT, amount: -100_000n }],
  });

  it('passes exactly one request call on the expected contract that costs the request fee', () => {
    expect(judgePrepared(good(), expectation)).toEqual([]);
    // The contract address may come with 0x or in capitals from the record.
    expect(judgePrepared(good(), { ...expectation, contractAddress: `0x${CONTRACT.toUpperCase()}` })).toEqual([]);
    // DUST imbalances are the network fee, which the wallet adds and shows.
    expect(judgePrepared({ ...good(), imbalances: [...good().imbalances, { segment: 0, tag: 'dust', raw: '', amount: -5n }] }, expectation)).toEqual([]);
  });

  it('passes a free request on a deployment without a fee', () => {
    expect(judgePrepared({ ...good(), imbalances: [] }, { ...expectation, requestFee: 0n })).toEqual([]);
  });

  it('refuses another contract, another circuit, or more than one call', () => {
    expect(judgePrepared({ ...good(), actions: [{ kind: 'call', address: 'cd'.repeat(32), entryPoint: 'request' }] }, expectation).join()).toMatch(/calls contract/);
    expect(judgePrepared({ ...good(), actions: [{ kind: 'call', address: CONTRACT, entryPoint: 'expire' }] }, expectation).join()).toMatch(/calls expire, not request/);
    const two = { ...good(), actions: [...good().actions, { kind: 'call' as const, address: CONTRACT, entryPoint: 'request' }] };
    expect(judgePrepared(two, expectation).join()).toMatch(/2 actions/);
    expect(judgePrepared({ ...good(), segments: [1, 2] }, expectation).join()).toMatch(/2 intents/);
    expect(judgePrepared({ ...good(), actions: [{ kind: 'deploy' }] }, expectation).join()).toMatch(/deploy action/);
    expect(judgePrepared({ ...good(), actions: [{ kind: 'maintenance' }] }, expectation).join()).toMatch(/maintenance action/);
  });

  it('refuses a transaction that would take more, or anything else, from the wallet', () => {
    const costing = (amount: bigint) => ({ ...good(), imbalances: [{ segment: 0, tag: 'unshielded', raw: NIGHT, amount }] });
    expect(judgePrepared(costing(-100_001n), expectation).join()).toMatch(/100001 NIGHT atoms/);
    expect(judgePrepared(costing(-5_000_000n), expectation).join()).toMatch(/not the request fee/);
    // Paying less than the fee is not this contract's request either.
    expect(judgePrepared(costing(-1n), expectation).join()).toMatch(/not the request fee/);
    const otherToken = { ...good(), imbalances: [...good().imbalances, { segment: 0, tag: 'unshielded', raw: '11'.repeat(32), amount: -3n }] };
    expect(judgePrepared(otherToken, expectation).join()).toMatch(/out of balance/);
    const shieldedToken = { ...good(), imbalances: [...good().imbalances, { segment: 0, tag: 'shielded', raw: NIGHT, amount: -3n }] };
    expect(judgePrepared(shieldedToken, expectation).join()).toMatch(/shielded token/);
    const fallible = { ...good(), imbalances: [...good().imbalances, { segment: 1, tag: 'unshielded', raw: NIGHT, amount: -3n }] };
    expect(judgePrepared(fallible, expectation).join()).toMatch(/segment 1/);
  });

  it('refuses coins, DUST actions or shielded offers the server already put in', () => {
    expect(judgePrepared({ ...good(), unshieldedOffers: 1 }, expectation).join()).toMatch(/unshielded coins/);
    expect(judgePrepared({ ...good(), dustActions: 1 }, expectation).join()).toMatch(/DUST actions/);
    expect(judgePrepared({ ...good(), shieldedOffers: 1 }, expectation).join()).toMatch(/shielded coins/);
    expect(judgePrepared({ ...good(), stage: 'Finalized' }, expectation).join()).toMatch(/not a proven, unsealed one/);
  });
});

describe('the refund address and seed in a prepared request', () => {
  const CONTRACT = 'ab'.repeat(32);
  const NIGHT = '00'.repeat(32);
  const refundTo = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const seed = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);
  const view = (occurrences: Record<string, number>): PreparedView => ({
    stage: 'Unbound',
    segments: [1],
    actions: [{ kind: 'call', address: CONTRACT, entryPoint: 'request' }],
    unshieldedOffers: 0,
    dustActions: 0,
    shieldedOffers: 0,
    imbalances: [{ segment: 0, tag: 'unshielded', raw: NIGHT, amount: -1n }],
    occurrences,
  });
  const e = { contractAddress: CONTRACT, requestFee: 1n, nightRaw: NIGHT, refundTo, seed };

  it('needs both in the call', () => {
    expect(judgePrepared(view({ [valueKey(refundTo)]: 1, [valueKey(seed)]: 1 }), e)).toEqual([]);
    expect(judgePrepared(view({ [valueKey(seed)]: 1 }), e).join()).toMatch(/refund address/);
    expect(judgePrepared(view({ [valueKey(refundTo)]: 1 }), e).join()).toMatch(/your seed/);
  });

  it("doesn't let the seed stand in for the refund address", () => {
    const same = { ...e, seed: refundTo };
    expect(judgePrepared(view({ [valueKey(refundTo)]: 1 }), same).join()).toMatch(/refund address/);
    expect(judgePrepared(view({ [valueKey(refundTo)]: 2 }), same)).toEqual([]);
  });

  it('looks for a value as a call writes it, without trailing zero bytes', () => {
    const padded = new Uint8Array(32);
    padded.set([7, 8, 9]);
    expect(valueKey(padded)).toBe('070809');
    expect(valueKey(refundTo)).toBe(Buffer.from(refundTo).toString('hex'));
    expect(occurrencesOf(Uint8Array.from([1, 2, 1, 2, 1]), Uint8Array.from([1, 2, 1]))).toBe(2);
    expect(occurrencesOf(Uint8Array.from([1, 2]), Uint8Array.from([1, 2, 3]))).toBe(0);
    expect(occurrencesOf(Uint8Array.from([1, 2]), new Uint8Array(0))).toBe(0);
  });
});

describe('the prover gate', () => {
  const later = () => {
    let resolve!: () => void;
    const p = new Promise<void>((r) => (resolve = r));
    return { p, resolve };
  };

  it('runs a few proofs at once, queues a few more, and turns the rest away at once', async () => {
    const gate = new ProverGate(2, 1);
    const jobs = [later(), later(), later()];
    const running: number[] = [];
    const runs = jobs.map((j, i) =>
      gate.run(async () => {
        running.push(i);
        await j.p;
        return i;
      }),
    );
    await Promise.resolve();
    expect(gate.load()).toEqual({ running: 2, waiting: 1 });
    expect(running).toEqual([0, 1]);
    expect(await gate.run(async () => 9)).toBeUndefined();
    jobs[0].resolve();
    expect(await runs[0]).toEqual({ value: 0 });
    await new Promise((r) => setTimeout(r, 0));
    expect(running).toEqual([0, 1, 2]);
    expect(gate.load()).toEqual({ running: 2, waiting: 0 });
    jobs[1].resolve();
    jobs[2].resolve();
    expect(await runs[1]).toEqual({ value: 1 });
    expect(await runs[2]).toEqual({ value: 2 });
    expect(gate.load()).toEqual({ running: 0, waiting: 0 });
  });

  it('frees the slot when a proof fails', async () => {
    const gate = new ProverGate(1, 0);
    await expect(gate.run(async () => Promise.reject(new Error('proof server down')))).rejects.toThrow(/down/);
    expect(gate.load()).toEqual({ running: 0, waiting: 0 });
    expect(await gate.run(async () => 'ok')).toEqual({ value: 'ok' });
  });

  it('refuses nonsense sizes', () => {
    expect(() => new ProverGate(0, 1)).toThrow();
    expect(() => new ProverGate(1, -1)).toThrow();
  });
});

describe('the cache of prepared requests', () => {
  it('keeps an entry for its lifetime and holds at most its size', () => {
    let now = 0;
    const cache = new TtlCache<string>(2, () => now);
    cache.set('a', 'A', 60_000);
    now = 59_999;
    expect(cache.get('a')).toBe('A');
    now = 60_000;
    expect(cache.get('a')).toBeUndefined();
    cache.set('a', 'A', 1000);
    cache.set('b', 'B', 1000);
    cache.set('c', 'C', 1000);
    expect(cache.size).toBe(2);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('c')).toBe('C');
  });
});

describe('the client a call is counted against', () => {
  const req = (xff: string | undefined, remote = '127.0.0.1') => ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: remote } }) as never;

  it('is the connection with no proxy, whatever the headers say', () => {
    expect(clientOf(req('203.0.113.9', '198.51.100.20'), 0)).toBe('198.51.100.20');
  });

  it("is the entry your own proxies added, counted from the right", () => {
    expect(clientOf(req('1.1.1.1, 2.2.2.2, 3.3.3.3'), 1)).toBe('3.3.3.3');
    expect(clientOf(req('1.1.1.1, 2.2.2.2, 3.3.3.3'), 2)).toBe('2.2.2.2');
    expect(clientOf(req(['1.1.1.1', '2.2.2.2'].join(',')), 1)).toBe('2.2.2.2');
    // Missing or short headers: the proxy's own address, one shared limit.
    expect(clientOf(req(undefined), 1)).toBe('127.0.0.1');
    expect(clientOf(req('  '), 1)).toBe('127.0.0.1');
  });

  it('counts IPv6 per /64 and IPv4-mapped addresses as IPv4', () => {
    expect(clientKey('2001:db8:aa:bb:1:2:3:4')).toBe('2001:db8:aa:bb::/64');
    expect(clientKey('2001:DB8:AA:BB::99')).toBe('2001:db8:aa:bb::/64');
    expect(clientKey('[2001:db8::1]')).toBe('2001:db8:0:0::/64');
    expect(clientKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(clientKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(clientKey('203.0.113.9')).toBe('203.0.113.9');
  });
});

describe('a private HTTP server', () => {
  it('is one on a loopback address with no proxy in front', () => {
    expect(privateHttp({ host: '127.0.0.1', proxyHops: 0 })).toBe(true);
    expect(privateHttp({ host: '127.0.0.2', proxyHops: 0 })).toBe(true);
    expect(privateHttp({ host: 'localhost', proxyHops: 0 })).toBe(true);
    expect(privateHttp({ host: '::1', proxyHops: 0 })).toBe(true);
    expect(privateHttp({ host: '127.0.0.1', proxyHops: 1 })).toBe(false);
    expect(privateHttp({ host: '0.0.0.0', proxyHops: 0 })).toBe(false);
    expect(privateHttp({ host: '10.0.0.5', proxyHops: 0 })).toBe(false);
    expect(privateHttp({ host: '127.0.0.1.example.com', proxyHops: 0 })).toBe(false);
  });
});
