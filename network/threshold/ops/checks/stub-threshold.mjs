// Stand-in for threshold.mjs's key helpers when checking duties.mjs (checks/duties.check.mjs).
export const seatKeyOf = (e, p) => `${e}:${p}`;
export const cellKeyOf = (e, d, i) => `${e}:${d}:${i}`;
export const shareKeyOf = (n, i) => `${n}:${i}`;
export const positionOf = (l, e, id) => l.positions.get(`${e}:${id}`) ?? 0;
