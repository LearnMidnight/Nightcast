#!/usr/bin/env node
// Finds where an indexer's DUST event timeline reaches ledger 9, so a fresh wallet can start its DUST history
// there instead of replaying all of it (about seven hours on Preprod in December 2026).
//
//   NIGHTCAST_INDEXER_URL=http://host:8088/api/v4/graphql NIGHTCAST_INDEXER_WS=ws://host:8088/api/v4/graphql/ws \
//     node deploy/scripts/dust-start.mjs --network preprod [--save] [--probe-secs 60]
//
// The wallet makes this search itself (wallet.ts, dustStartFor), but gives each probe 10 s and gives up when
// nothing answers from the newest event; on 19 Dec 2026 it found nothing on our own Preprod indexer. This asks
// the same questions with more patience (dust-start-core.mjs), prints each step, and says whether the answer is
// the one known for Blockfrost's indexer (KNOWN_DUST_START in wallet.ts): the same number means the two indexers
// number their events alike.
//
// --save writes the answer where the wallet looks for it (beside the wallet states, named for this indexer), so
// every wallet started with these two settings uses it. Without --save nothing is written. Reads only; no wallet,
// no secret.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { createClient } from 'graphql-ws';
import WebSocket from 'ws';
import { findStart } from './dust-start-core.mjs';

const { values } = parseArgs({ options: { network: { type: 'string', default: 'preprod' }, save: { type: 'boolean', default: false }, 'probe-secs': { type: 'string', default: '60' } } });
const url = process.env.NIGHTCAST_INDEXER_URL, ws = process.env.NIGHTCAST_INDEXER_WS;
if (!url || !ws) { console.error('Set NIGHTCAST_INDEXER_URL and NIGHTCAST_INDEXER_WS: this is for an indexer of your own.'); process.exit(2); }

// The protocol version ledger 9 starts at (the wallet SDK's V9NativeForkVersion), and what is known for Blockfrost.
const LEDGER_9 = 2000000n;
const KNOWN = { preprod: { cursor: 1857961n, version: 2001100n } };
const say = (m) => console.log(m);
const probeMs = Number(values['probe-secs']) * 1000;

const client = createClient({ url: ws, webSocketImpl: WebSocket, retryAttempts: 3 });
const QUERY = 'subscription DustLedgerEvents($id: Int) { dustLedgerEvents(id: $id) { id maxId protocolVersion } }';

/** The first DUST event from `id` on (the timeline's first for null), or undefined if none arrives in time. */
const firstFrom = (id) => new Promise((resolve, reject) => {
  let done = false;
  const finish = (f, v) => { if (done) return; done = true; clearTimeout(timer); stop(); f(v); };
  const stop = client.subscribe({ query: QUERY, variables: { id } }, {
    next: (m) => {
      if (m.errors?.length) return finish(reject, new Error(m.errors.map((e) => e.message).join('; ')));
      const e = m.data?.dustLedgerEvents;
      if (e) finish(resolve, { id: Number(e.id), maxId: Number(e.maxId), version: BigInt(e.protocolVersion) });
    },
    error: (e) => finish(reject, e instanceof Error ? e : new Error(Array.isArray(e) ? e.map((x) => x.message).join('; ') : String(e?.reason ?? e?.message ?? e))),
    complete: () => finish(resolve, undefined),
  });
  const timer = setTimeout(() => finish(resolve, undefined), probeMs);
});

const tag = (() => { const u = new URL(url); return `-at-${createHash('sha256').update(`${u.host}${u.pathname.replace(/\/+$/, '')}`).digest('hex').slice(0, 8)}`; })();
const file = join(process.env.NIGHTCAST_STATE_DIR ?? join(homedir(), 'nightcast-secrets', 'wallet-state'), `${values.network}${tag}-dust-ledger9-start.json`);

try {
  say(`Asking ${ws} (each probe waits up to ${probeMs / 1000} s)`);
  const started = Date.now();
  const start = await findStart(firstFrom, LEDGER_9, say);
  if (!start) { say('No start found: a wallet on this indexer replays the whole DUST history.'); process.exitCode = 1; }
  else {
    say(`\nThe DUST history reaches ledger 9 after event ${start.cursor} (version ${start.version}); found in ${Math.round((Date.now() - started) / 1000)} s.`);
    const known = KNOWN[values.network];
    if (known) say(start.cursor === known.cursor && start.version === known.version
      ? `That is the start known for Blockfrost's ${values.network} indexer: the two number their events alike.`
      : `Blockfrost's ${values.network} indexer has it after event ${known.cursor} (version ${known.version}): this indexer numbers its events differently, so use the number found here.`);
    if (values.save) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, JSON.stringify({ network: values.network, cursor: String(start.cursor), version: String(start.version) }) + '\n');
      say(`Saved to ${file}: a fresh wallet on this indexer starts its DUST history there.`);
    } else say(`Not saved. With --save it is written to ${file}`);
  }
} catch (e) {
  console.error(`stopped: ${e?.message ?? e}`);
  process.exitCode = 1;
} finally {
  await client.dispose();
}
