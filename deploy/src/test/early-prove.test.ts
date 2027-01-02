import { mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ContractState } from '@midnight-ntwrk/midnight-js-protocol/v9';
import * as cr from '@midnight-ntwrk/compact-runtime';
import {
  afterProving,
  dropHint,
  earlyProofs,
  earlyProveDir,
  predictedState,
  readHints,
  sameValue,
  stateHexOf,
  withProvenTx,
  writeHint,
  type EarlyHint,
  type EarlyProof,
} from '../early-prove.js';

const ID_A = 'aa'.repeat(32);
const ID_B = 'bb'.repeat(32);
const C = 'cc'.repeat(32);
const dir = () => mkdtempSync(join(tmpdir(), 'early-'));
const hint = (id: string, at = Date.now(), contract = C): EarlyHint => ({ contract, id, state: '00', at });
const atom = (b: number) => ({ value: [new Uint8Array([b])], alignment: [{ tag: 'atom' as const, value: { tag: 'bytes' as const, length: 1 } }] });

describe('early proving: the switch', () => {
  it('is on only with a folder', () => {
    expect(earlyProveDir({})).toBeUndefined();
    expect(earlyProveDir({ NIGHTCAST_EARLY_PROVE_DIR: '  ' })).toBeUndefined();
    expect(earlyProveDir({ NIGHTCAST_EARLY_PROVE_DIR: '/var/lib/x' })).toBe('/var/lib/x');
  });
});

describe('early proving: hints', () => {
  it('writes, reads (oldest first, this contract only) and drops', () => {
    const d = dir();
    writeHint(d, hint(ID_B, 2000));
    writeHint(d, hint(ID_A, 1000));
    writeHint(d, hint('dd'.repeat(32), 1500, 'ee'.repeat(32)));
    const got = readHints(d, C, { now: 3000 });
    expect(got.map((h) => h.id)).toEqual([ID_A, ID_B]);
    dropHint(d, ID_A);
    dropHint(d, ID_A); // twice is fine
    expect(readHints(d, C, { now: 3000 }).map((h) => h.id)).toEqual([ID_B]);
    expect(readdirSync(d).some((n) => n.endsWith('.tmp'))).toBe(false); // written by rename
  });

  it('refuses an id that is not 32 bytes of hex', () => {
    expect(() => writeHint(dir(), hint('../etc'))).toThrow(/not a request id/);
  });

  it('removes old hints, junk and stale temporary files', () => {
    const d = dir();
    writeHint(d, hint(ID_A, 0));
    writeHint(d, hint(ID_B, 10 * 60_000));
    writeFileSync(join(d, 'junk.json'), '{');
    writeFileSync(join(d, `${ID_B.replace('b', 'c')}.json`), JSON.stringify(hint(ID_B))); // name and id differ
    const tmp = join(d, `.${ID_A}.1.tmp`);
    writeFileSync(tmp, 'x');
    utimesSync(tmp, 0, 0);
    expect(readHints(d, C, { now: 10 * 60_000 + 1 }).map((h) => h.id)).toEqual([ID_B]);
    expect(readdirSync(d).sort()).toEqual([`${ID_B}.json`]);
  });

  it('gives nothing for a folder that does not exist', () => {
    expect(readHints(join(dir(), 'nope'), C)).toEqual([]);
  });
});

describe('early proving: the predicted state', () => {
  it('carries the data of a call (compact runtime) into the current state (ledger 9), keeping its era', () => {
    const next = cr.StateValue.newArray().arrayPush(cr.StateValue.newCell(atom(7))).arrayPush(cr.StateValue.newCell(atom(9)));
    const stateHex = stateHexOf(next.encode());
    const current = new ContractState();
    const p = predictedState(current, stateHex);
    expect(p.state.data.state.toString(true)).toBe(ContractState.deserialize(Buffer.from(stateHex, 'hex')).data.state.toString(true));
    expect(p.state.data.state.toString(true)).toContain('07');
    expect(p.serialized.era).toBe('v9');
    expect(current.data.state.toString(true)).not.toContain('07'); // the current state is left alone
  });
});

describe('early proving: proof providers', () => {
  const inner = () => {
    const calls: unknown[] = [];
    return { calls, p: { supportedEras: ['v9'], proveTx: async (tx: never) => (calls.push(tx), `proved ${String(tx)}`) } };
  };

  it('hands back the early proof for the very transaction proved early, and proves others', async () => {
    const { calls, p } = inner();
    const tx = { t: 1 };
    const shim = withProvenTx(p, tx, 'EARLY');
    expect(await shim.proveTx(tx as never)).toBe('EARLY');
    expect(await shim.proveTx('other' as never)).toBe('proved other');
    expect(calls).toEqual(['other']);
    expect(shim.supportedEras).toEqual(['v9']);
  });

  it('runs a step after proving, and a failing step changes nothing', async () => {
    const { p } = inner();
    const seen: string[] = [];
    expect(await afterProving(p, () => seen.push('hint')).proveTx('x' as never)).toBe('proved x');
    expect(seen).toEqual(['hint']);
    expect(await afterProving(p, () => { throw new Error('disk full'); }).proveTx('y' as never)).toBe('proved y');
  });

  it('does not run the step when proving fails', async () => {
    const seen: string[] = [];
    const failing = { proveTx: async (_tx: never) => { throw new Error('proof server down'); } };
    await expect(afterProving(failing, () => seen.push('hint')).proveTx('x' as never)).rejects.toThrow(/proof server/);
    expect(seen).toEqual([]);
  });
});

describe('early proving: comparing', () => {
  it('compares bigints and bytes by value', () => {
    expect(sameValue({ a: 1n, b: new Uint8Array([1, 2]) }, { a: 1n, b: new Uint8Array([1, 2]) })).toBe(true);
    expect(sameValue({ a: 1n }, { a: 2n })).toBe(false);
    expect(sameValue({ b: new Uint8Array([1]) }, { b: new Uint8Array([2]) })).toBe(false);
    expect(sameValue(1n, 1)).toBe(false);
  });
});

describe('early proving: one proof at a time', () => {
  const proof = (id: string): EarlyProof => ({ id, request: {}, oracleTerm: 1n, built: {}, proven: {} });
  const deferred = <T>() => {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
    return { promise, resolve, reject };
  };

  it('proves the oldest hint, one at a time, each once', async () => {
    const started: string[] = [];
    const waits = new Map<string, ReturnType<typeof deferred<EarlyProof | undefined>>>();
    const e = earlyProofs({ prove: (h) => { started.push(h.id); const d = deferred<EarlyProof | undefined>(); waits.set(h.id, d); return d.promise; } });
    e.offer([hint(ID_A), hint(ID_B)]);
    e.offer([hint(ID_A), hint(ID_B)]);
    expect(started).toEqual([ID_A]);
    expect(e.busy()).toBe(true);
    waits.get(ID_A)!.resolve(proof(ID_A));
    await new Promise((r) => setImmediate(r));
    expect(e.busy()).toBe(false);
    e.offer([hint(ID_A), hint(ID_B)]);
    expect(started).toEqual([ID_A, ID_B]);
    expect((await e.take(ID_A))?.id).toBe(ID_A);
    expect(await e.take(ID_A)).toBeUndefined(); // taken once
  });

  it('waits for a proof still being made, up to a limit', async () => {
    const d = deferred<EarlyProof | undefined>();
    const e = earlyProofs({ prove: () => d.promise });
    e.offer([hint(ID_A)]);
    setTimeout(() => d.resolve(proof(ID_A)), 20);
    expect((await e.take(ID_A, 5_000))?.id).toBe(ID_A);

    const never = earlyProofs({ prove: () => new Promise(() => undefined) });
    never.offer([hint(ID_B)]);
    expect(await never.take(ID_B, 20)).toBeUndefined();
  });

  it('counts a failed or declined proof as none, and says so', async () => {
    const log: string[] = [];
    const e = earlyProofs({ log: (m) => log.push(m), prove: async (h) => { if (h.id === ID_A) throw new Error('boom'); return undefined; } });
    e.offer([hint(ID_A)]);
    expect(await e.take(ID_A)).toBeUndefined();
    e.offer([hint(ID_A), hint(ID_B)]);
    expect(await e.take(ID_B)).toBeUndefined();
    expect(log.some((m) => m.includes('failed') && m.includes('boom'))).toBe(true);
  });

  it('forgets old proofs', async () => {
    let t = 0;
    const e = earlyProofs({ now: () => t, keepMs: 1000, prove: async (h) => proof(h.id) });
    e.offer([hint(ID_A)]);
    await new Promise((r) => setImmediate(r));
    t = 5000;
    e.offer([]);
    expect(await e.take(ID_A)).toBeUndefined();
  });
});
