// Run the shielded-payment probe in memory: the contract takes exact fees in its own test token,
// keeps them in one coin, and lets a claim key pull what it is owed, change kept. The in-memory
// runtime records shielded effects but doesn't run Zswap, so this checks the contract's rules and
// bookkeeping; whether the coins really move is for the Preview run.
import { webcrypto } from 'node:crypto';
import * as rt from '@midnight-ntwrk/compact-runtime';
import * as P from './out-shielded/contract/index.js';

const COIN = '0'.repeat(64);
const bytes = () => webcrypto.getRandomValues(new Uint8Array(32));
const domain = new Uint8Array(32); domain.set(Buffer.from('nightcast:probe-token'));
const FEE = 500_000n;

let secret = bytes();
const contract = new P.Contract({ claimSecret: ({ privateState }) => [privateState, secret] });
const address = rt.sampleContractAddress();
let state = (await contract.initialState(rt.createConstructorContext({}, COIN), FEE, domain)).currentContractState;
const call = async (circuit, args) => {
  const ctx = rt.createCircuitContext({ circuitId: circuit, contractAddress: address, coinPublicKeyOrZswapState: COIN, contractState: state, privateState: {}, time: 1_800_000_000 });
  const out = await contract.impureCircuits[circuit](ctx, ...args);
  state.data = out.context.queryContexts[address].state;
  return out;
};
let checks = 0;
const ok = (c, what) => { if (!c) throw new Error(`FAILED: ${what}`); checks++; console.log(`ok  ${what}`); };
const fails = async (pr, re, what) => { try { await pr; } catch (e) { ok(re.test(String(e?.message ?? e)), `${what} (${String(e?.message ?? e).slice(0, 90)})`); return; } ok(false, `${what}: did not fail`); };
const L = () => P.ledger(state.data);
const fx = (out) => out.context.queryContexts[address].effects;
const coin = (value, color = L().feeType) => ({ nonce: bytes(), color, value });

try {
  const operator = secret;
  const key = P.pureCircuits.claimKeyOf(operator);
  const m = fx(await call('mintTest', [1_000_000n]));
  ok(L().mints === 1n && m.shieldedMints.size === 1 && m.claimedShieldedSpends.length === 1, 'the test token mints to the caller');
  await fails(call('pay', [coin(FEE, bytes()), key]), /accepted token/, 'another token is refused');
  await fails(call('pay', [coin(FEE - 1n), key]), /exactly the fee/, 'less than the fee is refused');
  await fails(call('pay', [coin(FEE + 1n), key]), /exactly the fee/, 'more than the fee is refused');
  const p1 = fx(await call('pay', [coin(FEE), key]));
  ok(L().holding && L().pot.value === FEE && p1.claimedShieldedReceives.length === 1 && p1.claimedNullifiers.length === 0, 'the first fee becomes the pot (one coin received, nothing spent)');
  const p2 = fx(await call('pay', [coin(FEE), key]));
  ok(L().pot.value === 2n * FEE && p2.claimedNullifiers.length === 2 && p2.claimedShieldedSpends.length === 1, 'the second fee merges into it (pot and fee spent, one merged coin made)');
  ok(L().owed.lookup(key) === 2n * FEE, 'both are owed to the payee key');
  secret = bytes();
  await fails(call('claim', [1n]), /not that much is owed/, 'another secret claims nothing');
  secret = operator;
  await fails(call('claim', [3n * FEE]), /not that much is owed/, 'nobody claims more than owed');
  const c1 = fx(await call('claim', [FEE]));
  ok(L().owed.lookup(key) === FEE && L().holding && L().pot.value === FEE && c1.claimedNullifiers.length === 1 && c1.claimedShieldedSpends.length === 2, 'a part claim pays out and leaves the change in the pot (one spend, two coins made)');
  const c2 = fx(await call('claim', [FEE]));
  ok(L().owed.lookup(key) === 0n && !L().holding && c2.claimedShieldedSpends.length === 1, 'the last claim empties the pot (no change coin)');
  console.log(`${checks} checks passed`);
} catch (e) {
  console.log(`after ${checks} checks: ${String(e?.message ?? e).slice(0, 300)}`);
  process.exitCode = 1;
}
