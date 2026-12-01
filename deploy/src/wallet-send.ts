/**
 * `./nightcast wallet send`: what a send would do, worked out before anything is signed.
 * Pure, so it can be tested without a wallet.
 */

export type SendPlan = {
  /** NIGHT to send, in atoms (STAR). */
  atoms: bigint;
  /** NIGHT the wallet keeps, in atoms. */
  left: bigint;
};

/**
 * The amount to send and what is left, from the wallet's NIGHT and the request: either an
 * amount (in atoms) or all of it, never both. Throws with the reason when it can't be done.
 */
export const sendPlan = (night: bigint, want: { amount?: bigint; all?: boolean }): SendPlan => {
  const hasAmount = want.amount !== undefined && want.amount !== 0n;
  if (hasAmount === (want.all === true)) throw new Error('give either --amount <NIGHT> or --all');
  if (night <= 0n) throw new Error('the wallet holds no NIGHT');
  const atoms = want.all ? night : (want.amount as bigint);
  if (atoms <= 0n) throw new Error('--amount must be more than 0');
  if (atoms > night) throw new Error('the wallet holds less NIGHT than that');
  return { atoms, left: night - atoms };
};
