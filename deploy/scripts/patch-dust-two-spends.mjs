#!/usr/bin/env node
/**
 * Pay fees with two DUST spends, when asked to (ledger 9 workaround).
 *
 * Ledger 9 can refuse a small contract call whose fee is paid with exactly one
 * DUST spend: `1010 custom error 231`, OutsideTimeToDismiss. One spend adds
 * about 3 KB and 2.7 ms of apply time but barely raises the size-based time
 * allowance (2 µs a byte, at least 15 ms), so a call costing about 10 ms goes
 * just over. With zero, two or more spends it passes. Midnight lists it in the
 * ledger 9 release notes ("pay the fee with two or more DUST spends") and
 * tracks a fix as midnight-ledger#838 (an npm upgrade when it ships). Nightcast
 * hit it on 10 Nov 2026 with `depositBond`.
 *
 * The dust wallet (5.x, wallet SDK 2) picks the fewest coins that cover the
 * fee, which is always one, and has no setting for more. This patch adds one:
 * with `NIGHTCAST_DUST_MIN_SPENDS=2` in the environment, once the fee is
 * covered by fewer coins than that, the largest other coins that hold DUST
 * are added (as long as the wallet has them; any number up to 8 can be asked
 * for), and every coin pays at least 1 speck so each is a real spend. (The first version added the smallest other
 * coins: an empty one can't pay its speck, and on 11 Nov 2026 three of the
 * oracle's answers failed that way.) Without the variable nothing changes. A wallet with one
 * DUST coin still pays with one: give it a second NIGHT UTXO registered for
 * DUST (see `NIGHTCAST_REGISTER_NEW_NIGHT` in network.ts).
 *
 * A second, separate option: with `NIGHTCAST_DUST_LARGEST_FIRST=1` the fee is
 * gathered from the largest coins first instead of the smallest. The wallet's
 * own order takes the smallest coin with DUST, then the next, until the fee is
 * covered, so a wallet holding many small coins pays with many of them, each
 * adding about 3 KB and to the fee. On 26 Nov 2026 five 0.08 tNIGHT payments
 * (threshold network claims), each registered for DUST, made the next calls
 * pay with 7 or 8 spends and twice the fee. The order used is the wallet's own
 * `largestFirst`, which it otherwise tries only once the smallest-first pass
 * runs out. Dust wallets before 5.1 don't have it, and get only the first
 * option.
 *
 * Idempotent; runs on `npm install` next to patch-dust-fee-loop.mjs.
 *   node deploy/scripts/patch-dust-two-spends.mjs [--quiet] [--check] [--root <dir>]
 * --check exits 1 if a 5.x dust wallet is found whose code isn't the code this
 * patch knows (a release with the fix, or a change to rebase on).
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER = '/* nightcast: two dust spends */';
/**
 * The most coins NIGHTCAST_DUST_MIN_SPENDS can ask for. It was 4 until 3 Dec 2026, when a small contract call paid
 * for from the wallet's NIGHT needed 6 on Preprod (36.7 ms to dismiss against 29.0 ms allowed with 3 coins, 39.0
 * against 34.9 with 4: each coin adds about 2.3 ms and 6.0 ms of allowance).
 */
export const MAX_SPENDS = 8;
/** The line that caps it, as the patch wrote it before and as it writes it now: a wallet patched before is raised. */
export const OLD_CAP_LINE = '    return Number.isFinite(n) && n > 1 ? Math.min(n, 4) : 1;';
export const CAP_LINE = `    return Number.isFinite(n) && n > 1 ? Math.min(n, ${MAX_SPENDS}) : 1;`;
export const LARGEST_MARKER = '/* nightcast: largest dust first */';
/** Where the fee's coins are chosen (dust-wallet 5.1.0, dist/v2/Transacting.js). */
export const SELECTION_CALL = 'selectWithLargestFirstRetry(select, this.getCoinSelection())';
export const NEW_SELECTION_CALL = `selectWithLargestFirstRetry(select, ${LARGEST_MARKER} (typeof process !== 'undefined' && process.env?.NIGHTCAST_DUST_LARGEST_FIRST === '1' ? largestFirst : this.getCoinSelection()))`;

/** Where the fee, once covered, is spread over the chosen coins (dust-wallet 5.0.0, dist/v2/Transacting.js). */
export const BASE_CASE = `        if (deficit <= 0n) {
            return { fee, recipeInputs: distributeFeeAcrossInputs(inputs, fee - existingDust) };
        }`;
/** The end of distributeFeeAcrossInputs, after which the helpers go. */
export const SPREAD_END = '}, { result: [], remaining: fee }).result;\n';

export const HELPERS = `${MARKER}
const __nightcastMinSpends = () => {
    const raw = typeof process !== 'undefined' ? process.env?.NIGHTCAST_DUST_MIN_SPENDS : undefined;
    const n = Number.parseInt(raw ?? '', 10);
${CAP_LINE}
};
/** Like distributeFeeAcrossInputs, but with several coins asked for, every one pays at least 1 speck and the first the rest. */
const __nightcastSpread = (inputs, fee) => {
    if (__nightcastMinSpends() < 2 || inputs.length < 2 || fee < BigInt(inputs.length)) return distributeFeeAcrossInputs(inputs, fee);
    const first = fee - BigInt(inputs.length - 1);
    if (first > inputs[0].value || inputs.slice(1).some((input) => input.value < 1n)) return distributeFeeAcrossInputs(inputs, fee);
    return inputs.map((input, i) => ({ ...input, value: i === 0 ? first : 1n }));
};
`;

export const NEW_BASE_CASE = `        if (deficit <= 0n) {
            ${MARKER}
            const wanted = __nightcastMinSpends();
            const spare = remaining.filter((coin) => coin.value > 0n);
            if (inputs.length > 0 && inputs.length < wanted && spare.length > 0) {
                const extra = [...spare].sort((a, b) => (a.value > b.value ? -1 : a.value < b.value ? 1 : 0)).slice(0, wanted - inputs.length);
                const nextInputs = EArray.appendAll(inputs, extra);
                const nextFee = yield* feeWith(nextInputs);
                const rest = remaining.filter((coin) => !extra.some((taken) => taken.token.nonce === coin.token.nonce));
                return yield* go(rest, nextInputs, nextFee);
            }
            return { fee, recipeInputs: __nightcastSpread(inputs, fee - existingDust) };
        }`;

/**
 * Patch one Transacting.js source: the new source, 'already', or 'unknown'. The two options are added separately, so a
 * wallet patched before the second existed gets it on the next run; the second only where the wallet has `largestFirst`.
 */
export const patchSource = (src) => {
  let out = src;
  if (!out.includes(MARKER)) {
    if (out.split(BASE_CASE).length !== 2 || out.split(SPREAD_END).length !== 2) return 'unknown';
    out = out.replace(SPREAD_END, `${SPREAD_END}${HELPERS}`).replace(BASE_CASE, NEW_BASE_CASE);
  }
  // A wallet patched while the most was 4 coins.
  if (out.includes(MARKER) && out.split(OLD_CAP_LINE).length === 2) out = out.replace(OLD_CAP_LINE, CAP_LINE);
  if (!out.includes(LARGEST_MARKER) && out.split(SELECTION_CALL).length === 2 && out.includes('const largestFirst = ')) {
    out = out.replace(SELECTION_CALL, NEW_SELECTION_CALL);
  }
  return out === src ? 'already' : out;
};

const main = () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const quiet = process.argv.includes('--quiet');
  const check = process.argv.includes('--check');
  const extraRoots = process.argv.flatMap((a, i, all) => (a === '--root' && all[i + 1] ? [resolve(all[i + 1])] : []));

  const targets = new Set();
  const visit = (nmDir, depth = 0) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = readdirSync(nmDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const p = join(nmDir, e.name);
      const pkgs = e.name.startsWith('@') ? readdirSync(p, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => join(p, x.name)) : [p];
      for (const pkg of pkgs) {
        if (pkg.endsWith('wallet-sdk-dust-wallet')) {
          const f = join(pkg, 'dist', 'v2', 'Transacting.js');
          try {
            if (statSync(f).size > 0) targets.add(f);
          } catch {
            // a 4.x dust wallet: no v2 variant, nothing to do
          }
        }
        visit(join(pkg, 'node_modules'), depth + 1);
      }
    }
  };
  for (const dir of ['.', 'contract', 'sdk', 'deploy']) visit(join(root, dir, 'node_modules'));
  for (const extra of extraRoots) visit(join(extra, 'node_modules'));

  let patched = 0;
  let already = 0;
  let unknown = 0;
  for (const file of targets) {
    const result = patchSource(readFileSync(file, 'utf8'));
    if (result === 'already') already += 1;
    else if (result === 'unknown') unknown += 1;
    else {
      writeFileSync(file, result);
      patched += 1;
    }
  }
  if (!quiet || patched > 0) {
    const parts = [];
    if (patched) parts.push(`added to ${patched} file(s)`);
    if (already) parts.push(`${already} already there`);
    if (unknown) parts.push(`${unknown} with different code left alone`);
    if (!parts.length) parts.push('no dust wallet 5.x found');
    process.stderr.write(`Two-DUST-spend option (NIGHTCAST_DUST_MIN_SPENDS) and largest-first option (NIGHTCAST_DUST_LARGEST_FIRST): ${parts.join(', ')}\n`);
  }
  if (check && unknown > 0) process.exit(1);
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
