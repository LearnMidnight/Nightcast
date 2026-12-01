#!/usr/bin/env node
/**
 * Keys for a test deployment of the threshold network. Prints public values only; the secrets
 * stay in the files (mode 600), and an existing file is never overwritten.
 *
 *   node network/threshold/ops/keys.mjs house --dir <dir>
 *       The house's four operator keys, house-1.secret ... house-4.secret. Their ids are what the
 *       contract is deployed with.
 *   node network/threshold/ops/keys.mjs pools --dir <dir> [--count 12]
 *       Test stake pool keys pool-1.secret ... (Ed25519, standing in for real pools' keys) and the
 *       public list <dir>/pool-list.json: the keys in order, and the commitment the contract is
 *       deployed with. A real list is built from Cardano by a public rule, not here.
 *   node network/threshold/ops/keys.mjs operators --dir <dir> [--count 5]
 *       Independent operators' keys op-1.secret ... (each will need a pool's signature to count).
 *   node network/threshold/ops/keys.mjs sign --dir <dir> --pool <n> --message <64 hex>
 *       Test pool n's signature over the 32 bytes an operator's `link --pool` printed, for its
 *       `link --signature`: how a tester's operator is linked without the pool's key leaving <dir>.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fromHex, hex, jsonText, newOperatorFile, newPoolFile, operatorFrom, poolList, poolSignRaw, readJson, say } from './common.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { dir: { type: 'string' }, count: { type: 'string' }, pool: { type: 'string' }, message: { type: 'string' } } });
const mode = positionals[0];
if (!values.dir) throw new Error('--dir <dir> is required (where the key files are kept)');
const dir = values.dir;

const operatorFiles = (prefix, count) => {
  for (let n = 1; n <= count; n++) {
    const file = join(dir, `${prefix}-${n}.secret`);
    const made = !existsSync(file);
    const id = made ? newOperatorFile(file, `${prefix}-${n}`) : operatorFrom(file).id;
    say(`${`${prefix}-${n}`.padEnd(8)} ${hex(id)}${made ? '  (new)' : ''}`);
  }
};

if (mode === 'house') {
  operatorFiles('house', 4);
} else if (mode === 'operators') {
  operatorFiles('op', Number(values.count ?? 5));
} else if (mode === 'pools') {
  const count = Number(values.count ?? 12);
  const pools = [];
  for (let n = 1; n <= count; n++) {
    const file = join(dir, `pool-${n}.secret`);
    const made = !existsSync(file);
    const pub = made ? newPoolFile(file, `pool-${n}`) : readJson(file).public;
    pools.push({ name: `pool-${n}`, public: pub });
    say(`${`pool-${n}`.padEnd(8)} ${pub}${made ? '  (new)' : ''}`);
  }
  const list = poolList(pools.map((p) => p.public));
  const out = join(dir, 'pool-list.json');
  writeFileSync(out, jsonText({ note: 'Test stake pool keys, in list order. The contract is deployed with `root`.', pools, batches: list.batches.length, root: hex(list.root) }));
  say(`${count} pools in ${list.batches.length} batches; the list's commitment is ${hex(list.root)}`);
  say(`written to ${out}`);
} else if (mode === 'sign') {
  // A test pool vouches for a tester's operator without its key leaving this folder: the tester sends the
  // 32 bytes `link --pool <this pool's public key>` printed, and gets back the signature for `link --signature`.
  // The bytes are a hash (of the contract, the operator, the pool's link count and how long the signature is
  // good), so what is signed can't be read from them: for test pools only, which is all poolSignRaw signs with.
  const n = Number(values.pool);
  if (!Number.isInteger(n) || n < 1) throw new Error('--pool <n>: the test pool\'s number (pool-<n>.secret in --dir)');
  const text = String(values.message ?? '').trim().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/i.test(text)) throw new Error('--message <hex>: the 32 bytes `link --pool` printed (64 hex characters)');
  const file = join(dir, `pool-${n}.secret`);
  if (!existsSync(file)) throw new Error(`no ${file}`);
  say(`pool-${n}, public key ${readJson(file).public}`);
  say(`its signature over ${text.toLowerCase()}:`);
  say('');
  say(`  ${hex(poolSignRaw(file, fromHex(text)))}`);
  say('');
  say('The operator then runs: link --signature <that>');
} else {
  process.stderr.write('usage: node network/threshold/ops/keys.mjs house|pools|operators --dir <dir> [--count N]\n       node network/threshold/ops/keys.mjs sign --dir <dir> --pool <n> --message <64 hex>\n');
  process.exitCode = 2;
}
