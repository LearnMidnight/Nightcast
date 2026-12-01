import { describe, expect, it } from 'vitest';
import { sendPlan } from '../wallet-send.js';

const N = 1_000_000n;

describe('wallet send: the plan', () => {
  it('sends an amount and keeps the rest', () => {
    expect(sendPlan(10_000n * N, { amount: 2_500n * N })).toEqual({ atoms: 2_500n * N, left: 7_500n * N });
  });
  it('sends everything with --all', () => {
    expect(sendPlan(14_191_600_000n, { all: true })).toEqual({ atoms: 14_191_600_000n, left: 0n });
  });
  it('sends the whole balance when the amount is exactly it', () => {
    expect(sendPlan(5n * N, { amount: 5n * N })).toEqual({ atoms: 5n * N, left: 0n });
  });
  it('needs one of --amount and --all, not both and not neither', () => {
    expect(() => sendPlan(5n * N, {})).toThrow(/either --amount/);
    expect(() => sendPlan(5n * N, { amount: 0n })).toThrow(/either --amount/);
    expect(() => sendPlan(5n * N, { amount: 1n * N, all: true })).toThrow(/either --amount/);
  });
  it('refuses more than the wallet holds, and an empty wallet', () => {
    expect(() => sendPlan(5n * N, { amount: 5n * N + 1n })).toThrow(/less NIGHT/);
    expect(() => sendPlan(0n, { all: true })).toThrow(/no NIGHT/);
  });
});
