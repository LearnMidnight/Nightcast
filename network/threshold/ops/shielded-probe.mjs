#!/usr/bin/env node
/**
 * The shielded-payment probe on Preview: can a contract take a fee in a shielded token, keep every fee
 * in one coin, and let whoever is owed pull a payout to their own coin key? (src/shielded-probe.compact
 * and docs/SHIELDED.md say why this is asked.) A throwaway contract with its own test token: the
 * threshold network, its operators and their wallets are not touched (the deployed threshold contract
 * is only read, as every ops script does when it opens the wallet).
 *
 * The probe contract has no admin key in its own code. It is deployed here with midnight-js's
 * deployContract, which gives it a fresh, unused maintenance key: fine for a throwaway test contract,
 * and NOT how a Nightcast contract is deployed (those are deployed locked, see docs/DESIGN-PRINCIPLES.md).
 *
 *   node network/threshold/ops/shielded-probe.mjs --wallet <file> --dir <folder> [--network preview]
 *       [--proof-server-port 6304] [--fee 500000] [--log <file>]
 *
 * It needs check/out-shielded built WITH proving keys (bash network/threshold/check/run-shielded.sh, which
 * also runs the in-memory checks). Then, from the wallet:
 *   1. deploys the probe, with a fee of --fee atoms of its own test token;
 *   2. mintTest: mints 3 fees' worth of the test token to the wallet, and waits until the wallet shows it;
 *   3. pay, twice: pays the fee in the shielded token, owed to a claim key whose secret only this run
 *      holds. Checked: the pot holds one fee, then two, and the wallet's test token went down by each;
 *   4. claim, twice: pulls one fee (change stays in the pot), then the other (the pot empties). Checked:
 *      the pot and what is owed, and the wallet's test token back up to where it started.
 * It spends only DUST (for the six transactions); the test token is the probe's own and has no value.
 *
 * The runtime's own "ok" lines show proof 0 s for these calls (their proofs go through this script's own prover, which
 * still takes NIGHTCAST_PROOF_LOCK); the seconds for each step are in the results file.
 *
 * What is done is kept in <dir>/shielded-probe.json, so a run that stops (code 75: the wallet lost the
 * network) goes on where it stopped when started again. Findings: <dir>/shielded-probe-results.json.
 */
import { webcrypto } from 'node:crypto';
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { firstValueFrom, filter } from 'rxjs';
import { CompiledContract } from '@midnight-ntwrk/compact-js';
import { StateValue } from '@midnight-ntwrk/compact-runtime';
import { deployContract, findDeployedContract } from '@midnight-ntwrk/midnight-js/contracts';
import { createShieldedCoinInfo, decodeRawTokenType, encodeShieldedCoinInfo } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { NodeZkConfigProvider, nodeZkConfigRegistry } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import { ROOT, errorText, fromHex, hex, jsonText, readJson, readRecord, say, sleep } from './common.mjs';
import { openRuntime } from './runtime.mjs';

const { values } = parseArgs({
  options: {
    wallet: { type: 'string' }, dir: { type: 'string' }, log: { type: 'string' }, network: { type: 'string', default: 'preview' },
    'proof-server-port': { type: 'string', default: '6304' }, fee: { type: 'string', default: '500000' }, 'dust-spends': { type: 'string', default: '3' },
    'proof-container': { type: 'string' },
  },
});
if (!values.wallet || !values.dir) {
  process.stderr.write('usage: node network/threshold/ops/shielded-probe.mjs --wallet <file> --dir <folder> [--network preview]\n');
  process.exit(2);
}
if (values.network === 'mainnet') throw new Error('the shielded probe is for test networks only');

// ------------------------------------------------------------------ the compiled probe
const OUT = process.env.NIGHTCAST_SHIELDED_PROBE_BUILD ?? join(ROOT, 'check', 'out-shielded');
if (!existsSync(join(OUT, 'contract', 'index.js')) || !existsSync(join(OUT, 'keys'))) {
  throw new Error(`no compiled shielded probe with keys in ${OUT}: run bash network/threshold/check/run-shielded.sh first (without SKIP_ZK)`);
}
const mod = await import(pathToFileURL(join(OUT, 'contract', 'index.js')).href);
const ID = 'shielded-probe';

// ------------------------------------------------------------------ what has been done
const journalFile = join(values.dir, 'shielded-probe.json');
const resultsFile = join(values.dir, 'shielded-probe-results.json');
const journal = existsSync(journalFile) ? readJson(journalFile) : { network: values.network, started: new Date().toISOString(), done: {} };
// The claim secret: throwaway, for a throwaway contract, kept so a run can go on after stopping.
journal.claimSecret ??= hex(webcrypto.getRandomValues(new Uint8Array(32)));
journal.fee ??= values.fee;
const save = () => writeFileSync(journalFile, jsonText(journal), { mode: 0o600 });
save();

const FEE = BigInt(journal.fee);
const secret = fromHex(journal.claimSecret);
const payee = mod.pureCircuits.claimKeyOf(secret);
const domain = new Uint8Array(32);
domain.set(new TextEncoder().encode('nightcast:probe-token'));
const compiled = CompiledContract.withCompiledFileAssets(
  CompiledContract.withWitnesses(CompiledContract.make(ID, mod.Contract), { claimSecret: ({ privateState }) => [privateState, secret] }),
  OUT,
);

// One proof at a time among the processes sharing NIGHTCAST_PROOF_LOCK (the operators share the proof
// server, and one proof can take 5 GB): the same file and the same rule as runtime.mjs and consumer-probe.mjs.
const proofLock = process.env.NIGHTCAST_PROOF_LOCK;
const lockedProof = async (f, alive) => {
  if (!proofLock) return f();
  let told = false;
  for (;;) {
    try { writeFileSync(proofLock, `${process.pid}\n`, { flag: 'wx' }); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let stale = false;
      try {
        const pid = Number(readFileSync(proofLock, 'utf8').trim());
        try { process.kill(pid, 0); } catch { stale = true; }
        if (Date.now() - statSync(proofLock).mtimeMs > 15 * 60_000) stale = true;
      } catch { stale = true; }
      if (stale) { try { unlinkSync(proofLock); } catch { /* taken meanwhile */ } continue; }
      if (!told) { say('waiting for an operator\'s proof to finish (they share the proof server)'); told = true; }
      alive();
      await sleep(2_000);
    }
  }
  try { return await f(); } finally { try { if (readFileSync(proofLock, 'utf8').trim() === String(process.pid)) unlinkSync(proofLock); } catch { /* gone */ } }
};

const main = async () => {
  const record = readRecord(values.network);
  await openRuntime({
    network: values.network, proofServerPort: Number(values['proof-server-port']), walletFile: values.wallet, address: record.contractAddress,
    log: values.log, saveDir: values.dir, dustSpends: Number(values['dust-spends']), proofContainer: values['proof-container'], handlePrefix: ID,
  }, async ({ session, wallet, providers: base, readState, call, alive, coinsNow, coinsText }) => {
    say(`wallet: ${coinsText(await coinsNow())}`);
    const prover = httpClientProofProvider({ url: session.config.proofServer, zkConfigProvider: await nodeZkConfigRegistry(OUT), timeout: 60 * 60_000 });
    const proofProvider = new Proxy(prover, {
      get: (t, k) => {
        const v = t[k];
        return typeof v === 'function' ? (...a) => lockedProof(() => v.apply(t, a), alive) : v;
      },
    });
    const providers = { ...base, zkConfigProvider: new NodeZkConfigProvider(OUT, { verify: 'require-if-present' }), proofProvider };
    const ledgerAt = async (address) => {
      const s = await readState(address);
      alive();
      return s ? mod.ledger(StateValue.decode(s.data.state.encode())) : null;
    };
    const until = async (look, what, ms = 300_000) => {
      const end = Date.now() + ms;
      for (;;) {
        const got = await look().catch(() => undefined);
        if (got) return got;
        if (Date.now() > end) throw new Error(`the chain did not show ${what} within ${ms / 1000} s`);
        await sleep(5_000);
      }
    };
    /** The wallet's shielded balance of one token type, once synced (0 if it holds none). */
    const shieldedOf = async (raw) => {
      const s = await firstValueFrom(wallet.wallet.state().pipe(filter((x) => x.isSynced)));
      alive();
      const b = s.shielded?.balances ?? {};
      return BigInt((b instanceof Map ? b.get(raw) : b[raw]) ?? 0);
    };
    const step = async (key, what, circuit, send, more) => {
      if (journal.done[key]) { say(`done already: ${what}`); return journal.done[key]; }
      const started = Date.now();
      const r = await call(what, circuit, send);
      const row = { what, time: new Date().toISOString(), txId: r?.public?.txId, status: r?.public?.status, seconds: Math.round((Date.now() - started) / 1000), ...(more ? await more(r) : {}) };
      journal.done[key] = row;
      save();
      return row;
    };

    // 1. deploy
    const d = await step('deploy', `deploy the shielded probe (fee ${FEE} atoms of its own test token)`, 'deploy', async () => {
      const x = await deployContract(providers, { compiledContract: compiled, privateStateId: ID, initialPrivateState: {}, args: [FEE, domain] });
      return { public: x.deployTxData.public };
    }, (r) => ({ address: String(r.public.contractAddress) }));
    const address = d.address;
    say(`probe ${address}`);
    await until(() => readState(address), 'the probe');
    const h = await findDeployedContract(providers, { contractAddress: address, compiledContract: compiled, privateStateId: ID, initialPrivateState: {} });
    const raw = decodeRawTokenType((await ledgerAt(address)).feeType);
    journal.tokenType = raw;
    save();

    // 2. the test token
    journal.startBalance ??= String(await shieldedOf(raw));
    save();
    await step('mint', `mintTest: ${3n * FEE} atoms of the test token to the wallet`, 'mintTest', () => h.callTx.mintTest(3n * FEE));
    const minted = await until(async () => { const v = await shieldedOf(raw); return v >= BigInt(journal.startBalance) + 3n * FEE ? v : undefined; }, 'the minted test token in the wallet (a finding in itself: it means this wallet does not pick up coins a contract sends to its key, see docs/SHIELDED.md)', 600_000);
    say(`  the wallet holds ${minted} atoms of the test token`);

    // 3. two fees in
    const coinNow = () => encodeShieldedCoinInfo(createShieldedCoinInfo(raw, FEE));
    for (const [i, n] of [['pay1', 1n], ['pay2', 2n]]) {
      await step(i, `pay: fee ${n} in the shielded token, owed to the run's claim key`, 'pay', () => h.callTx.pay(coinNow(), payee), async () => {
        const l = await until(async () => { const x = await ledgerAt(address); return x.paid >= n ? x : undefined; }, `fee ${n}`);
        return { pot: String(l.pot.value), owed: String(l.owed.lookup(payee)), walletToken: String(await shieldedOf(raw)) };
      });
    }
    // 4. two payouts pulled
    for (const [i, left] of [['claim1', 1n], ['claim2', 0n]]) {
      await step(i, `claim: pull one fee (${left ? 'change stays in the pot' : 'the pot empties'})`, 'claim', () => h.callTx.claim(FEE), async () => {
        const l = await until(async () => { const x = await ledgerAt(address); return x.owed.lookup(payee) === left * FEE ? x : undefined; }, 'the claim');
        await sleep(15_000);
        return { pot: String(l.holding ? l.pot.value : 0n), holding: l.holding, owed: String(l.owed.lookup(payee)), walletToken: String(await shieldedOf(raw)) };
      });
    }

    // findings
    const J = journal.done;
    const findings = {
      network: values.network, probe: address, tokenType: raw, fee: String(FEE),
      feesMergedIntoOneCoin: J.pay1?.pot === String(FEE) && J.pay2?.pot === String(2n * FEE),
      partClaimKeptChange: J.claim1?.holding === true && J.claim1?.pot === String(FEE),
      lastClaimEmptied: J.claim2?.holding === false,
      walletTokenBackToMinted: J.claim2 ? BigInt(J.claim2.walletToken) === BigInt(journal.startBalance) + 3n * FEE : null,
      steps: J,
    };
    writeFileSync(resultsFile, jsonText(findings));
    say(`fees merged into one coin: ${findings.feesMergedIntoOneCoin}; a part claim kept the change: ${findings.partClaimKeptChange}; the last claim emptied the pot: ${findings.lastClaimEmptied}; the wallet got its payouts: ${findings.walletTokenBackToMinted}`);
    say(`results: ${resultsFile}`);
  });
};

main().catch((e) => { say(`stopped: ${errorText(e)}`); process.exitCode = process.exitCode || 1; });
