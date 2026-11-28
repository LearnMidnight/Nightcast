// Stand-in for common.mjs when checking duties.mjs without the wallet and contract packages (checks/duties.check.mjs).
export const T = { Phase: { seating: 0, dealing: 1, serving: 2, failed: 3 }, Status: { pending: 0, fulfilled: 1 } };
export const hex = (b) => (typeof b === 'string' ? b : Buffer.from(b).toString('hex'));
