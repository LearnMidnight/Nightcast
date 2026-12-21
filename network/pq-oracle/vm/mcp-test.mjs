// A request through a Nightcast MCP server serving the PQ contract, the way LunaSpin's site asks: one
// nightcast_request_random, then nightcast_check_request every few seconds until the answer is in.
// Prints how long each part took.
//
//   node network/pq-oracle/vm/mcp-test.mjs [--port 6351] [--purpose <text>]
import { webcrypto } from 'node:crypto';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { port: { type: 'string', default: '6351' }, purpose: { type: 'string', default: `pq mcp test ${new Date().toISOString().slice(0, 19)}` } } });
const url = `http://127.0.0.1:${values.port}/mcp`;
const say = (m) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${m}\n`);
let n = 0;
const call = async (name, args) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`${name}: ${body.error.message}`);
  return { text: body.result.content.map((c) => c.text).join('\n'), isError: body.result.isError === true };
};

const health = await fetch(`http://127.0.0.1:${values.port}/health`).then((r) => r.json()).catch(() => undefined);
if (!health) throw new Error(`no MCP server on 127.0.0.1:${values.port}: bash network/pq-oracle/vm/pq-<network>.sh mcp-start (it takes a minute to open)`);
const seed = Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('hex');
const started = Date.now();
const secs = () => Math.round((Date.now() - started) / 1000);
say(`asking for a random value: purpose "${values.purpose}"`);
const req = await call('nightcast_request_random', { purpose: values.purpose, seed });
const id = /request id: ([0-9a-f]{64})/.exec(req.text)?.[1];
if (req.isError || !id) {
  process.stdout.write(`${req.text}\n`);
  process.exit(1);
}
say(`request ${id.slice(0, 16)}… answered by the server after ${secs()} s`);
for (;;) {
  const c = await call('nightcast_check_request', { id, purpose: values.purpose, seed });
  if (/status: fulfilled/.test(c.text)) {
    say(`fulfilled: ${secs()} s from asking`);
    process.stdout.write(`${c.text}\n`);
    process.exit(c.isError ? 1 : 0);
  }
  if (/status: expired/.test(c.text) || secs() > 900) {
    process.stdout.write(`${c.text}\n`);
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 3_000));
}
