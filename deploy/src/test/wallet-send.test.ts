import { describe, expect, it } from 'vitest';
import { sendLanded, sendPlan } from '../wallet-send.js';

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

describe('wallet send: has it landed', () => {
  it("isn't taken as landed while the spent coin and its change are in flight", () => {
    // 1 Dec 2026: 14,191.6 in coins of 5,000 and 9,191.6; sending 10 booked the 5,000 coin.
    expect(sendLanded(14_191_600_000n, 10n * N, { night: 9_191_600_000n, pending: 5_000n * N })).toBe(false);
  });
  it('has landed once nothing is booked and the change is back', () => {
    expect(sendLanded(14_191_600_000n, 10n * N, { night: 14_181_600_000n, pending: 0n })).toBe(true);
  });
  it("hasn't landed if the balance is unchanged", () => {
    expect(sendLanded(14_191_600_000n, 10n * N, { night: 14_191_600_000n, pending: 0n })).toBe(false);
  });
  it('--all: zero with coins still booked is in flight; zero with none booked has landed', () => {
    expect(sendLanded(10_000n * N, 10_000n * N, { night: 0n, pending: 10_000n * N })).toBe(false);
    expect(sendLanded(10_000n * N, 10_000n * N, { night: 0n, pending: 0n })).toBe(true);
  });
});
