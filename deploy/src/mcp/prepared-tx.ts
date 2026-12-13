/**
 * Reading a prepared request transaction (caller-pays, docs/CALLER-PAYS.md) with the caller's own copy of the
 * ledger, so a wallet can check it before balancing and signing it: `checkPreparedRequest`.
 */
import * as v8 from '@midnight-ntwrk/midnight-js-protocol/v8';
import * as v9 from '@midnight-ntwrk/midnight-js-protocol/v9';
import { LedgerTransaction } from '@midnight-ntwrk/midnight-js/types';
import { judgePrepared, occurrencesOf, type PreparedView, valueKey } from './caller-pays.js';

/** The ledger eras a prepared transaction can come in. */
export type PreparedEra = 'v8' | 'v9';
export const isPreparedEra = (s: unknown): s is PreparedEra => s === 'v8' || s === 'v9';

type AnyLedger = typeof v8 | typeof v9;
const ledgerOf = (era: PreparedEra): AnyLedger => (era === 'v8' ? v8 : v9);

const text = (ep: Uint8Array | string): string => (typeof ep === 'string' ? ep : new TextDecoder().decode(ep));

/**
 * The view `judgePrepared` checks, read from the bytes, counting where each of `values` appears (as a call
 * writes it). Throws when the bytes aren't a proven, unsealed transaction.
 */
export const viewOfPrepared = (era: PreparedEra, bytes: Uint8Array, values: Uint8Array[] = []): PreparedView => {
  // Checks the header the ledger writes for a proven, unbound transaction of this era.
  LedgerTransaction.fromBytes(era, 'Unbound', bytes);
  const L = ledgerOf(era);
  const tx = (L.Transaction as typeof v9.Transaction).deserialize('signature', 'proof', 'pre-binding', bytes);
  const segments = [...(tx.intents?.keys() ?? [])];
  const actions: PreparedView['actions'] = [];
  let unshieldedOffers = 0;
  let dustActions = 0;
  for (const s of segments) {
    const intent = tx.intents!.get(s)!;
    for (const a of intent.actions) {
      if (a instanceof L.ContractCall) actions.push({ kind: 'call', address: String(a.address), entryPoint: text(a.entryPoint) });
      else if (a instanceof L.ContractDeploy) actions.push({ kind: 'deploy' });
      else if (a instanceof L.MaintenanceUpdate) actions.push({ kind: 'maintenance' });
      else actions.push({ kind: 'other' });
    }
    const offers = [intent.guaranteedUnshieldedOffer, intent.fallibleUnshieldedOffer];
    unshieldedOffers += offers.filter((o) => o !== undefined && (o.inputs.length > 0 || o.outputs.length > 0)).length;
    if (intent.dustActions !== undefined) dustActions += 1;
  }
  const shieldedOffers = (tx.guaranteedOffer ? 1 : 0) + (tx.fallibleOffer?.size ?? 0);
  const imbalances: PreparedView['imbalances'] = [];
  for (const segment of [0, ...segments]) {
    for (const [token, amount] of tx.imbalances(segment)) {
      imbalances.push({ segment, tag: token.tag, raw: 'raw' in token ? String(token.raw) : '', amount });
    }
  }
  const occurrences: Record<string, number> = {};
  for (const v of values) {
    const key = valueKey(v);
    occurrences[key] = occurrencesOf(bytes, Buffer.from(key, 'hex'));
  }
  return { stage: 'Unbound', segments, actions, unshieldedOffers, dustActions, shieldedOffers, imbalances, occurrences };
};

/**
 * What is wrong with a prepared request for a caller who trusts `contractAddress` and its `requestFee` (from
 * the caller's own deployment record, never from the server), and who wants a missed request refunded to
 * `refundTo` (and, when given, asked with `seed`). Empty: safe to balance, sign and submit.
 */
export const checkPreparedRequest = (
  era: PreparedEra,
  bytes: Uint8Array,
  expect: { contractAddress: string; requestFee: bigint; refundTo?: Uint8Array; seed?: Uint8Array },
): string[] => {
  let view: PreparedView;
  try {
    view = viewOfPrepared(era, bytes, [expect.refundTo, expect.seed].filter((x): x is Uint8Array => x !== undefined));
  } catch (err) {
    return [`it can't be read as a proven, unsealed ${era} transaction: ${err instanceof Error ? err.message : String(err)}`];
  }
  return judgePrepared(view, { ...expect, nightRaw: String(ledgerOf(era).unshieldedToken().raw) });
};
