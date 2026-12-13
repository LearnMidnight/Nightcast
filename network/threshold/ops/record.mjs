// Each operator's track record on a threshold network contract, read from the chain (no wallet, no secret).
//   node network/threshold/ops/record.mjs [--network preview] [--json <file>]
// The contract is the deployment record's (NIGHTCAST_TNET_RECORD, or deployments/<network>.json).
// What it counts: record-core.mjs.
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { ContractState } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { blockfrostProjectId, connect } from '@nightcast/deploy';
import { ledgerOf, readRecord, say } from './common.mjs';
import { clock, seatKeyOf, shareKeyOf, short } from './threshold.mjs';
import { recordText, trackRecord } from './record-core.mjs';

const { values } = parseArgs({
  options: {
    network: { type: 'string', default: 'preprod' }, json: { type: 'string' }, 'proof-server-port': { type: 'string', default: '6304' },
  },
});
const record = readRecord(values.network);
const session = await connect(values.network, { proofServerPort: Number(values['proof-server-port']), projectId: blockfrostProjectId(values.network), waitForBlockfrost: true });
try {
  const r = await indexerPublicDataProvider(session.config.indexer, session.config.indexerWS).queryContractState(record.contractAddress);
  if (!r) throw new Error(`the indexer shows no contract at ${record.contractAddress}`);
  const l = ledgerOf((r.contractState ?? r).deserialize({ v9: ContractState }));
  const rec = { network: values.network, contract: record.contractAddress, ...trackRecord(l, { seatKey: seatKeyOf, shareKey: shareKeyOf }, Math.floor(Date.now() / 1000)) };
  process.stdout.write(`contract ${record.contractAddress} on ${values.network}\n`);
  process.stdout.write(recordText(rec, { short: (id) => short(Buffer.from(id, 'hex')), clock: (s) => clock(BigInt(s)) }) + '\n');
  if (values.json) {
    writeFileSync(values.json, JSON.stringify(rec, null, 2) + '\n');
    say(`written to ${values.json}`);
  }
} finally {
  await session.shutdown().catch(() => undefined);
}
