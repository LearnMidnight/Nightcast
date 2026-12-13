/**
 * Nightcast PQ on the simulator: the compiled circuits match the reference
 * construction (src/vrf.ts) and the fixed vectors, the oracle can answer only
 * with its own secret and only one way, and v1's fees, bonds and key rotation
 * still work with the hash-based key. Every call is also put through the zkir
 * check a proof server does, so the circuits' constraints hold for real runs.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { proofDataIntoSerializedPreimage } from '@midnight-ntwrk/compact-runtime';
import * as zkir from '@midnight-ntwrk/zkir-v2';
import { pureCircuits, Status } from '../managed/nightcast-pq/contract/index.js';
import { NightcastSimulator } from '../simulator.js';
import { evaluate, fromHex, generateSecret, publicKey, toHex } from '../vrf.js';

const VECTORS = JSON.parse(readFileSync(fileURLToPath(new URL('../../test-vectors.json', import.meta.url)), 'utf8')) as {
  vectors: { sk: string; alpha: string; key: string; output: string }[];
};

const bytes = (s: string) => {
  const b = new Uint8Array(32);
  b.set(new TextEncoder().encode(s));
  return b;
};
const addr = (n: number) => new Uint8Array(32).fill(n);

type ProofData = { input: unknown; output: unknown; publicTranscript: unknown; privateTranscriptOutputs: unknown };
type Run = { circuit: string; proofData: ProofData };

const FEE = 2_000_000n;
const COLLATERAL = 10_000_000n;
const MAX = 3_600n;

const setup = (o: { fee?: bigint; collateral?: bigint; acceptKey?: boolean } = {}) => {
  const runs: Run[] = [];
  const sk = generateSecret();
  const operatorSecret = generateSecret();
  const sim = new NightcastSimulator({
    oracleSecretKey: sk,
    operatorSecret,
    minWindow: 60n,
    maxWindow: MAX,
    requestFee: o.fee ?? 0n,
    collateralPerRequest: o.collateral ?? 0n,
    acceptKey: o.acceptKey,
    onProof: (circuit, proofData) => runs.push({ circuit, proofData: proofData as ProofData }),
  });
  let n = 0;
  const ask = (refundTo?: Uint8Array) => sim.request(bytes('t'), bytes(`s${++n}`), BigInt(sim.now) + 600n, sim.requester, refundTo);
  return { sim, sk, operatorSecret, runs, ask };
};

const ZKIR = fileURLToPath(new URL('../managed/nightcast-pq/zkir/', import.meta.url));
const irs = new Map<string, Uint8Array>();
const provider = {
  async lookupKey(circuit: string) {
    if (!irs.has(circuit)) irs.set(circuit, zkir.jsonIrToBinary(readFileSync(`${ZKIR}${circuit}.zkir`, 'utf8')));
    return { ir: irs.get(circuit)!, proverKey: new Uint8Array(), verifierKey: new Uint8Array() };
  },
  async getParams(): Promise<Uint8Array> {
    throw new Error('checking needs no parameters');
  },
};
const failingChecks = async (runs: Run[]) => {
  const failed: string[] = [];
  for (const { circuit, proofData: p } of runs) {
    try {
      await zkir.check(
        proofDataIntoSerializedPreimage(p.input as never, p.output as never, p.publicTranscript as never, p.privateTranscriptOutputs as never, circuit),
        provider,
      );
    } catch (err) {
      failed.push(`${circuit}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return failed;
};

describe('the construction', () => {
  it('matches the fixed vectors, in the circuits and in the reference code', () => {
    expect(VECTORS.vectors.length).toBeGreaterThan(0);
    for (const v of VECTORS.vectors) {
      const sk = fromHex(v.sk);
      const alpha = fromHex(v.alpha);
      expect(toHex(publicKey(sk))).toBe(v.key);
      expect(toHex(evaluate(sk, alpha))).toBe(v.output);
      expect(toHex(pureCircuits.publicKey(sk)), 'circuit publicKey vs plain SHA-256').toBe(v.key);
      expect(toHex(pureCircuits.evaluate(sk, alpha)), 'circuit evaluate vs plain SHA-256').toBe(v.output);
    }
  });

  it('matches the reference code for random secrets and ids', () => {
    for (let i = 0; i < 25; i++) {
      const sk = generateSecret();
      const alpha = generateSecret();
      expect(toHex(pureCircuits.publicKey(sk))).toBe(toHex(publicKey(sk)));
      expect(toHex(pureCircuits.evaluate(sk, alpha))).toBe(toHex(evaluate(sk, alpha)));
    }
  });

  it('gives different outputs for different ids and different secrets', () => {
    const sk = generateSecret();
    const a = evaluate(sk, bytes('a'));
    expect(toHex(a)).not.toBe(toHex(evaluate(sk, bytes('b'))));
    expect(toHex(a)).not.toBe(toHex(evaluate(generateSecret(), bytes('a'))));
    expect(toHex(a)).toBe(toHex(evaluate(sk, bytes('a'))));
  });

  it('separates the key from the output (different domains)', () => {
    const sk = generateSecret();
    expect(toHex(publicKey(sk))).not.toBe(toHex(evaluate(sk, new Uint8Array(32))));
  });
});

describe('requests and answers', () => {
  it('stores no curve point and answers with exactly evaluate(sk, id)', async () => {
    const { sim, sk, runs, ask } = setup();
    const id = ask();
    const r = sim.getLedger().requests.lookup(id);
    expect(r.status).toBe(Status.pending);
    expect(toHex(r.oracleKey)).toBe(toHex(publicKey(sk)));
    expect('point' in r).toBe(false);

    const out = sim.fulfil(id);
    expect(toHex(out)).toBe(toHex(evaluate(sk, id)));
    const done = sim.getLedger().requests.lookup(id);
    expect(done.status).toBe(Status.fulfilled);
    expect(toHex(done.output)).toBe(toHex(out));
    expect(await failingChecks(runs)).toEqual([]);
  });

  it('refuses an answer from any other secret, a second answer, and a late one', () => {
    const { sim, ask } = setup();
    const id = ask();
    expect(() => sim.fulfil(id, { oracleSecretKey: generateSecret() })).toThrow(/not the oracle/);
    sim.fulfil(id);
    expect(() => sim.fulfil(id)).toThrow(/not pending/);

    const late = ask();
    sim.advance(601);
    expect(() => sim.fulfil(late)).toThrow(/expired/);
    sim.expire(late);
    expect(sim.getLedger().requests.lookup(late).status).toBe(Status.expired);
  });

  it('activates the key only for the holder of its secret', () => {
    const { sim, sk } = setup({ acceptKey: false });
    expect(sim.getLedger().oracleKeyReady).toBe(false);
    expect(() => sim.acceptOracleKey({ oracleSecretKey: generateSecret() })).toThrow(/does not match/);
    sim.acceptOracleKey({ oracleSecretKey: sk });
    expect(sim.getLedger().oracleKeyReady).toBe(true);
    expect(toHex(sim.getLedger().oracleKey)).toBe(toHex(publicKey(sk)));
  });
});

describe('fees and bonds (as v1)', () => {
  it('pays the fee to the oracle on an answer, and fee plus collateral to the requester on an expiry', async () => {
    const { sim, runs, ask } = setup({ fee: FEE, collateral: COLLATERAL });
    sim.depositBond(2n);
    const answered = ask();
    sim.fulfil(answered);
    expect(sim.paidTo(sim.oraclePayout)).toBe(FEE);

    const skipped = ask(addr(0x33));
    sim.advance(601);
    sim.expire(skipped);
    expect(sim.paidTo(addr(0x33))).toBe(FEE + COLLATERAL);
    expect(sim.getLedger().bondSlots).toBe(1n);
    expect(await failingChecks(runs)).toEqual([]);
  });
});

describe('key rotation (as v1)', () => {
  it('applies to new requests only, and only once the new oracle accepts', async () => {
    const { sim, sk: oldSk, runs } = setup();
    const deadline = BigInt(sim.now) + 600n;
    const oldId = sim.request(bytes('t'), bytes('before'), deadline);

    const newSk = generateSecret();
    sim.proposeOracleKey(publicKey(newSk));
    expect(() => sim.acceptOracleKey({ oracleSecretKey: newSk })).toThrow(/still waiting/);
    sim.approveOracleKey();
    sim.acceptOracleKey({ oracleSecretKey: newSk });
    const newId = sim.request(bytes('t'), bytes('after'), deadline);
    expect(toHex(sim.getLedger().requests.lookup(newId).oracleKey)).toBe(toHex(publicKey(newSk)));

    expect(() => sim.fulfil(oldId, { oracleSecretKey: newSk })).toThrow(/not the oracle/);
    expect(() => sim.fulfil(newId, { oracleSecretKey: oldSk })).toThrow(/not the oracle/);
    expect(toHex(sim.fulfil(oldId, { oracleSecretKey: oldSk }))).toBe(toHex(evaluate(oldSk, oldId)));
    expect(toHex(sim.fulfil(newId, { oracleSecretKey: newSk }))).toBe(toHex(evaluate(newSk, newId)));
    expect(await failingChecks(runs)).toEqual([]);
  });

  it('makes an unapproved replacement wait the longest request window', () => {
    const { sim } = setup();
    const newSk = generateSecret();
    sim.proposeOracleKey(publicKey(newSk));
    expect(sim.getLedger().oracleKeyChangeAt).toBe(BigInt(sim.now) + 600n + MAX);
    sim.advance(Number(MAX) + 600 - 10);
    expect(() => sim.acceptOracleKey({ oracleSecretKey: newSk })).toThrow(/still waiting/);
    sim.advance(20);
    sim.acceptOracleKey({ oracleSecretKey: newSk });
    expect(toHex(sim.getLedger().oracleKey)).toBe(toHex(publicKey(newSk)));
  });
});
