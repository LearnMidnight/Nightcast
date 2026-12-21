#!/usr/bin/env node
/**
 * Make Nightcast PQ's secrets in a folder (mode 700; each file mode 600; an existing file is never
 * overwritten, so running it again only fills in what is missing):
 *   oracle.secret     the oracle's 32-byte secret; its key, SHA-256("ncpq:key:v0" || sk), goes on chain
 *   operator.secret   the operator's secret (proposes key changes and the next operator)
 *   requester.secret  a requester's secret (LunaSpin's request service, or a test sender)
 * Only the public parts are printed. Keep the folder off shared places; the oracle secret is what makes
 * its answers, so it never goes on a web server.
 *
 *   node network/pq-oracle/ops/keys.mjs init --dir <dir>
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { hex, newSecretFile, readJson, say } from './common.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { dir: { type: 'string' } } });
if (positionals[0] !== 'init' || !values.dir) {
  process.stderr.write('usage: node network/pq-oracle/ops/keys.mjs init --dir <dir>\n');
  process.exit(2);
}
for (const kind of ['oracle', 'operator', 'requester']) {
  const file = join(values.dir, `${kind}.secret`);
  if (existsSync(file)) { say(`${kind}: kept ${file} (public ${readJson(file).public})`); continue; }
  say(`${kind}: made ${file} (public ${hex(newSecretFile(file, kind))})`);
}
