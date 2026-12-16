// The indexer's own errors are waited out; anything else is thrown at once (node network/threshold/ops/checks/hiccups.check.mjs).
import assert from 'node:assert/strict';
import { HICCUP_PAUSES_MS, indexerHiccup, throughHiccups } from '../hiccups.mjs';

const gql = (m) => Object.assign(new Error(m), { name: 'CombinedGraphQLErrors' });
assert.ok(indexerHiccup(gql('Internal Server Error Internal Server Error')));
assert.ok(indexerHiccup(new Error('fetch failed', { cause: new Error('ECONNRESET') })));
assert.ok(indexerHiccup(new Error('Request failed with status 503')));
assert.ok(!indexerHiccup(new Error('register first')));
assert.ok(!indexerHiccup(new Error('failed assert: that ceremony is over')));

const quiet = () => {};
const noWait = async () => {};
// fails twice with the indexer's error, then answers
let tries = 0;
assert.equal(await throughHiccups(async () => { if (++tries < 3) throw gql('Internal Server Error'); return 'ledger'; }, 'x', HICCUP_PAUSES_MS, noWait, quiet), 'ledger');
assert.equal(tries, 3);
// another kind of error: thrown at once, not tried again
tries = 0;
await assert.rejects(throughHiccups(async () => { tries++; throw new Error('no contract at abc'); }, 'x', HICCUP_PAUSES_MS, noWait, quiet), /no contract/);
assert.equal(tries, 1);
// the indexer never answers: thrown after every pause has been waited
tries = 0;
const waited = [];
await assert.rejects(throughHiccups(async () => { tries++; throw gql('Internal Server Error'); }, 'x', HICCUP_PAUSES_MS, async (ms) => { waited.push(ms); }, quiet), /Internal Server Error/);
assert.equal(tries, HICCUP_PAUSES_MS.length + 1);
assert.deepEqual(waited, HICCUP_PAUSES_MS);
console.log('indexer hiccups: all checks passed');
