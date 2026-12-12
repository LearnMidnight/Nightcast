import type { WitnessContext } from '@midnight-ntwrk/compact-runtime';
import type { Ledger } from './managed/nightcast-pq/contract/index.js';

/**
 * Private state held by whoever runs a Nightcast PQ circuit locally.
 *
 * As v1's (contract/src/witnesses.ts), except that the oracle's secret is 32
 * random bytes, not a Jubjub scalar.
 *
 * - The oracle sets `oracleSecretKey` (needed for `fulfil`).
 * - The operator sets `operatorSecret` (needed for `proposeOracleKey`,
 *   `proposeOperator`, and by the incoming operator for `acceptOperator`).
 * - Requesters set `requesterSecret` (needed for `request`); its commitment
 *   identifies them and goes into every request id they create.
 * - Anyone calling `expire` needs nothing.
 *
 * None of this ever leaves the caller's machine: the circuits only prove facts
 * about it.
 */
export type NightcastPrivateState = {
  readonly oracleSecretKey?: Uint8Array;
  readonly operatorSecret?: Uint8Array;
  readonly requesterSecret?: Uint8Array;
};

export const emptyPrivateState = (): NightcastPrivateState => ({});

export const witnesses = {
  oracleSecretKey({ privateState }: WitnessContext<Ledger, NightcastPrivateState>): [NightcastPrivateState, Uint8Array] {
    if (privateState.oracleSecretKey === undefined) {
      throw new Error('Nightcast PQ: no oracle secret key in private state');
    }
    return [privateState, privateState.oracleSecretKey];
  },

  operatorSecret({ privateState }: WitnessContext<Ledger, NightcastPrivateState>): [NightcastPrivateState, Uint8Array] {
    if (privateState.operatorSecret === undefined) {
      throw new Error('Nightcast PQ: no operator secret in private state');
    }
    return [privateState, privateState.operatorSecret];
  },

  requesterSecret({ privateState }: WitnessContext<Ledger, NightcastPrivateState>): [NightcastPrivateState, Uint8Array] {
    if (privateState.requesterSecret === undefined) {
      throw new Error('Nightcast PQ: no requester secret in private state');
    }
    return [privateState, privateState.requesterSecret];
  },
};
