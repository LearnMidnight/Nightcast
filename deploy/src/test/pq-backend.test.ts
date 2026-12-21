/**
 * The MCP server's backend for Nightcast PQ (mcp/pq-backend.ts), against a stand-in for the compiled
 * contract: the record, the checks, sending, and the tools end to end (a request answered, then checked).
 * The real contract is compiled with Compact 0.36.1 (network/pq-oracle); its own checks are there.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encodeContractAddress } from '@midnight-ntwrk/compact-runtime';
import { parsePqRecord, type PqBuild, pqBackend, pqDeploymentChecks, type PqLedger, type PqRequest, pqRequestChecks, type PqStateView } from '../mcp/pq-backend.js';
import { nightcastTools } from '../mcp/tools.js';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const sha = (...parts: (string | Uint8Array)[]) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(typeof p === 'string' ? Buffer.from(p) : p);
  return new Uint8Array(h.digest());
};
const ADDRESS = 'e975193aeb0a29fbfbd0f8126f34f7638bb74b3938a80dc69f889eec1c73b0c1';
const ORACLE_SECRET = new Uint8Array(32).fill(7);
const ORACLE_KEY = sha('key', ORACLE_SECRET);
const REQUESTER = new Uint8Array(32).fill(5);

// Stand-ins for the compiled contract's pure circuits (the real ones hash with domain separation, in-circuit).
const P = {
  pureCircuits: {
    requestId: (d: { bytes: Uint8Array }, requester: Uint8Array, tag: Uint8Array, seed: Uint8Array) => sha('alpha', d.bytes, requester, tag, seed),
    requesterCommitmentOf: (s: Uint8Array) => sha('requester', s),
  },
};
const KEYS = new Map([
  ['fulfil', new Uint8Array([1, 2, 3])],
  ['request', new Uint8Array([4, 5, 6])],
  ['expire', new Uint8Array([7, 8])],
]);

/** A chain with one PQ contract: its requests, and the state view the checks read. */
const chain = (o: { locked?: boolean; ops?: Map<string, Uint8Array> } = {}) => {
  const requests = new Map<string, PqRequest>();
  const ledger: PqLedger = {
    requests: { member: (id) => requests.has(hex(id)), lookup: (id) => requests.get(hex(id))! },
    oracleKey: ORACLE_KEY,
    oracleKeyReady: true,
    bondSlots: 20n,
  };
  const ops = o.ops ?? KEYS;
  const state: PqStateView = {
    maintenanceAuthority: o.locked === false ? { committee: [{}], threshold: 1 } : { committee: [], threshold: 1 },
    operations: () => [...ops.keys()],
    operation: (name) => (ops.has(name) ? { verifierKey: ops.get(name)! } : undefined),
  };
  const build: PqBuild = { dir: '/nowhere', P, ledgerOf: () => ledger, verifierKeys: KEYS };
  const add = (id: Uint8Array, tag: Uint8Array, requester: Uint8Array, deadline: bigint, key = ORACLE_KEY) =>
    requests.set(hex(id), { status: 0, requester, tag, oracleKey: key, deadline, output: new Uint8Array(32), fee: 100_000n, collateral: 1_000_000n });
  const fulfil = (id: Uint8Array) => {
    const r = requests.get(hex(id))!;
    requests.set(hex(id), { ...r, status: 1, output: sha('out', ORACLE_SECRET, id) });
  };
  return { requests, ledger, state, build, add, fulfil };
};

const RECORD = parsePqRecord(
  JSON.stringify({
    network: 'preview',
    contractAddress: ADDRESS,
    oracleKey: hex(ORACLE_KEY),
    settings: { min: '60', max: '86400', fee: '100000', collateral: '1000000' },
    verifierKeys: {},
  }),
);

describe('the PQ deployment record', () => {
  it('reads what ops/deploy.mjs writes', () => {
    expect(RECORD.contractAddress).toBe(ADDRESS);
    expect(RECORD.settings.fee).toBe('100000');
  });
  it('refuses a record that is not one, naming what is missing', () => {
    expect(() => parsePqRecord('{"network":"preview","contractAddress":"zz"}', 'x.json')).toThrow(/x\.json.*contract address.*oracle key.*settings\.min/);
  });
});

describe('the PQ checks', () => {
  it('pass for a locked contract with exactly the build circuits and keys', () => {
    const c = chain();
    const checks = pqDeploymentChecks(c.build, c.state, ADDRESS);
    expect(checks.map((x) => [x.name, x.ok])).toEqual([
      ['contract exists', true],
      ['locked', true],
      ['the published circuits', true],
    ]);
  });
  it('fail when the contract is missing, unlocked, or its circuits differ', () => {
    expect(pqDeploymentChecks(chain().build, null, ADDRESS)).toEqual([{ name: 'contract exists', ok: false, detail: `nothing at ${ADDRESS}` }]);
    expect(pqDeploymentChecks(chain().build, chain({ locked: false }).state, ADDRESS).find((x) => x.name === 'locked')?.ok).toBe(false);
    const odd = new Map(KEYS);
    odd.set('fulfil', new Uint8Array([9]));
    odd.delete('expire');
    odd.set('steal', new Uint8Array([1]));
    const circuits = pqDeploymentChecks(chain().build, chain({ ops: odd }).state, ADDRESS).find((x) => x.name === 'the published circuits')!;
    expect(circuits.ok).toBe(false);
    expect(circuits.detail).toBe('extra: steal; missing: expire; keys differ: fulfil');
  });
  it('check a request: the bound key, the id from tag and seed, and the answer', () => {
    const c = chain();
    const tag = new Uint8Array(32).fill(1);
    const seed = new Uint8Array(32).fill(2);
    const requester = P.pureCircuits.requesterCommitmentOf(REQUESTER);
    const id = P.pureCircuits.requestId({ bytes: encodeContractAddress(ADDRESS) }, requester, tag, seed);
    c.add(id, tag, requester, 2_000_000_000n);
    const pending = pqRequestChecks(RECORD, c.build, c.state, id, c.requests.get(hex(id)), { tag, seed });
    expect(pending.map((x) => [x.name, x.ok])).toEqual([
      ['contract exists', true],
      ['locked', true],
      ['the published circuits', true],
      ['request exists', true],
      ['bound to the published oracle key', true],
      ['id matches the tag and seed', true],
      ['answered', false],
    ]);
    c.fulfil(id);
    const done = pqRequestChecks(RECORD, c.build, c.state, id, c.requests.get(hex(id)), { tag, seed });
    expect(done.every((x) => x.ok)).toBe(true);
    expect(done.at(-1)!.detail).toMatch(/SHA-256\(domain, oracle secret, id\)/);
    // Another seed is another request: the id check catches a swap.
    const swapped = pqRequestChecks(RECORD, c.build, c.state, id, c.requests.get(hex(id)), { tag, seed: new Uint8Array(32).fill(3) });
    expect(swapped.find((x) => x.name === 'id matches the tag and seed')?.ok).toBe(false);
  });
  it('flag a request bound to another key, and an expired one', () => {
    const c = chain();
    const id = new Uint8Array(32).fill(9);
    c.add(id, new Uint8Array(32), new Uint8Array(32), 1n, new Uint8Array(32).fill(4));
    c.requests.set(hex(id), { ...c.requests.get(hex(id))!, status: 2 });
    const checks = pqRequestChecks(RECORD, c.build, c.state, id, c.requests.get(hex(id)));
    expect(checks.find((x) => x.name === 'bound to the published oracle key')?.ok).toBe(false);
    expect(checks.find((x) => x.name === 'answered')?.detail).toMatch(/expired.*never redrawn/);
    expect(pqRequestChecks(RECORD, c.build, c.state, new Uint8Array(32), undefined).at(-1)).toMatchObject({ name: 'request exists', ok: false });
  });
});

describe('the PQ backend', () => {
  /** A backend whose wallet sends to the stand-in chain; `answer` makes the oracle answer at once. */
  const setup = (o: { answer?: boolean; opened?: boolean } = {}) => {
    const c = chain();
    const lines: string[] = [];
    let release: (v: unknown) => void = () => undefined;
    const providers = o.opened === false ? new Promise((r) => (release = r)) : Promise.resolve({});
    const backend = pqBackend('preview', RECORD, c.build, async () => c.state, {
      secret: REQUESTER,
      refundTo: Promise.resolve(new Uint8Array(32).fill(8)),
      providers,
      log: (l) => lines.push(l),
      send: async (tag, seed, deadline, refundTo) => {
        expect(hex(refundTo)).toBe('08'.repeat(32));
        const id = backend.idFor(tag, seed);
        c.add(id, tag, P.pureCircuits.requesterCommitmentOf(REQUESTER), deadline);
        if (o.answer) c.fulfil(id);
        return { txId: 'tx1' };
      },
    });
    return { c, backend, lines, release };
  };

  it('takes its settings from the record and ids from the requester commitment', () => {
    const { backend } = setup();
    expect([backend.minWindow, backend.maxWindow, backend.requestFee, backend.collateralPerRequest]).toEqual([60, 86_400, 100_000n, 1_000_000n]);
    const tag = new Uint8Array(32).fill(1);
    const seed = new Uint8Array(32).fill(2);
    expect(hex(backend.idFor(tag, seed))).toBe(hex(P.pureCircuits.requestId({ bytes: encodeContractAddress(ADDRESS) }, P.pureCircuits.requesterCommitmentOf(REQUESTER), tag, seed)));
  });

  it('refuses to send while the wallet is still opening', async () => {
    const { backend, release } = setup({ opened: false });
    expect(backend.notReady?.()).toMatch(/still opening/);
    await expect(backend.submit(new Uint8Array(32), new Uint8Array(32), 1n)).rejects.toThrow(/still opening/);
    release({});
    await new Promise((r) => setTimeout(r, 0));
    expect(backend.notReady?.()).toBeUndefined();
  });

  it('serves the tools: a request the oracle answers, then checked and derived', async () => {
    const { backend, lines } = setup({ answer: true });
    await new Promise((r) => setTimeout(r, 0));
    const tools = nightcastTools(backend, { answerWithinMs: 2_000 });
    const run = (name: string, args: Record<string, unknown>) => tools.find((t) => t.name === name)!.run(args, { client: 'a' });
    const seed = 'ab'.repeat(32);
    const req = await run('nightcast_request_random', { purpose: 'lunaspin-test', seed });
    expect(req.isError).toBeFalsy();
    const id = /request id: ([0-9a-f]{64})/.exec(req.text)?.[1];
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(lines.some((l) => l.startsWith(`request ${id} on chain`))).toBe(true);
    const check = await run('nightcast_check_request', { id, purpose: 'lunaspin-test', seed });
    expect(check.isError).toBeFalsy();
    expect(check.text).toMatch(/status: fulfilled/);
    expect(check.text).toMatch(/bound to the published oracle key/);
    const output = /output: ([0-9a-f]{64})/.exec(check.text)?.[1];
    expect(output).toBe(hex(sha('out', ORACLE_SECRET, Uint8Array.from(Buffer.from(id!, 'hex')))));
    const derived = await run('nightcast_derive', { output, kind: 'integer', min: 1, max: 6 });
    expect(derived.isError).toBeFalsy();
  });
});
