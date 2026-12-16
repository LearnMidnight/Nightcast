// Stand-in for common.mjs when checking duties.mjs without the wallet and contract packages (checks/duties.check.mjs).
// splitRankOf: a made-up rank (the value is a number here), enough to check that the cut sends the smallest half.
export const T = { Phase: { seating: 0, dealing: 1, serving: 2, failed: 3 }, Status: { pending: 0, fulfilled: 1 }, pureCircuits: { splitRankOf: (value, p) => (BigInt(value) * 7919n + BigInt(p) * 104729n) % 1000n } };
export const hex = (b) => (typeof b === 'string' ? b : Buffer.from(b).toString('hex'));
