// What the hash network's scripts run with: imported first, before common.mjs reads any of it.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// The hash network's contract and its witnesses (common.mjs), not the curve-based network's.
process.env.NIGHTCAST_TNET_KIND = 'hash';
// Its compiled contract: what check/run-hash-net.sh leaves in check/out-hash-net.
process.env.NIGHTCAST_TNET_BUILD ??= join(root, 'check', 'out-hash-net');
// Fees from the largest DUST coins first, and NIGHT that arrives is registered for DUST (as the operators of the curve-based network).
process.env.NIGHTCAST_DUST_LARGEST_FIRST ??= '1';
process.env.NIGHTCAST_REGISTER_NEW_NIGHT ??= '1';
