#!/usr/bin/env node
/**
 * The consumer probe on Preprod: can a contract ask the threshold network for a value, pay for it
 * and read it back, contract to contract? (src/consumer-probe-oracle.compact says why this is asked.)
 * Throwaway contracts only: the deployed threshold contract, its operators and their wallets are not
 * touched (the deployed contract is only read, for its settings).
 *
 *   node network/threshold/ops/consumer-probe.mjs --wallet <file> --dir <folder> [--log <file>]
 *       [--network preprod] [--proof-server-port 6304] [--fund 2] [--dust-spends 3]
 *
 * It needs check/out-consumer (bash network/threshold/check/run-consumer.sh, which also runs the two
 * contracts together in memory first). Then, from the wallet:
 *   1. deploys the stand-in network contract, with the deployed threshold contract's own settings
 *      (slack, epoch, answering time, fee, open requests), and the stand-in game pointing at it;
 *   2. puts --fund tNIGHT into the game;
 *   3. ask: the game asks the network contract for a value, paying the fee out of what it holds: ONE
 *      transaction, two contracts, two proofs. Checked afterwards: who the network contract was
 *      told called it, the request id, and both contracts' balances;
 *   4. the wallet calls requestFor directly, to see what a wallet is recorded as;
 *   5. fulfil: the stand-in for the committee gives the first request its value;
 *   6. take: the game reads that value from the network contract, again across contracts;
 *   7. askPaidBySender: the same request with the fee left to the sender. This one may be refused:
 *      that is a finding, not a failure.
 * It spends about --fund + 1 tNIGHT (it stays in the throwaway contracts) and DUST.
 *
 * Ledger 9 allows a transaction 2 microseconds of checking for each of its bytes, and paying the fee with
 * more DUST coins makes it bigger by more than it costs. So before a transaction is sent, the wallet's own
 * check prices it with the chain's parameters (ops.mjs prices with the ledger's default ones, which came out
 * about 5 ms low on Preprod on 3 Dec 2026). One that is over is NOT sent: the step is tried again with as
 * many coins as the shortfall calls for (--dust-spends to start with, 8 at most), and what each step needed
 * is part of what the probe finds.
 *
 * What is done is kept in <dir>/consumer-probe.json, so a run that stops (code 75: the wallet lost
 * the network, as in ops.mjs) goes on where it stopped when started again. The verdict and every
 * finding are printed at the end and written to <dir>/consumer-probe-results.json.
 */
import { webcrypto } from 'node:crypto';
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { CompiledContract } from '@midnight-ntwrk/compact-js';
import { StateValue, encodeContractAddress } from '@midnight-ntwrk/compact-runtime';
import { deployContract, findDeployedContract } from '@midnight-ntwrk/midnight-js/contracts';
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { NodeZkConfigProvider, nodeZkConfigRegistry } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import { Transaction, unshieldedToken } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { ROOT, errorText, fromHex, hex, jsonText, night, readJson, readRecord, say, sleep, tn } from './common.mjs';
import { openRuntime } from './runtime.mjs';
import { describeTx } from './threshold.mjs';

const { values } = parseArgs({
  options: {
    wallet: { type: 'string' }, dir: { type: 'string' }, log: { type: 'string' }, network: { type: 'string', default: 'preprod' }, 'proof-server-port': { type: 'string', default: '6304' },
    fund: { type: 'string', default: '2' }, 'dust-spends': { type: 'string', default: '3' }, 'dust-wait': { type: 'string', default: '120' }, stall: { type: 'string', default: '10' },
    'open-wait': { type: 'string', default: '30' }, lead: { type: 'string', default: '60' }, 'lead-cross': { type: 'string', default: '180' }, 'proof-container': { type: 'string' },
  },
});
if (!values.wallet || !values.dir) {
  process.stderr.write('usage: node network/threshold/ops/consumer-probe.mjs --wallet <file> --dir <folder> [--log <file>]\n');
  process.exit(2);
}

// ------------------------------------------------------------------ the two compiled contracts
const OUT = process.env.NIGHTCAST_CONSUMER_PROBE_BUILD ?? join(ROOT, 'check', 'out-consumer');
const load = async (name, witnesses) => {
  const dir = join(OUT, name);
  if (!existsSync(join(dir, 'contract', 'index.js')) || !existsSync(join(dir, 'keys'))) throw new Error(`no compiled ${name} contract with keys in ${dir}: run bash network/threshold/check/run-consumer.sh first`);
  const mod = await import(pathToFileURL(join(dir, 'contract', 'index.js')).href);
  const made = CompiledContract.make(`consumer-probe-${name}`, mod.Contract);
  const withW = witnesses ? CompiledContract.withWitnesses(made, witnesses) : CompiledContract.withVacantWitnesses(made);
  return { name, dir, mod, id: `consumer-probe-${name}`, compiled: CompiledContract.withCompiledFileAssets(withW, dir) };
};
const O = await load('oracle');
const G = await load('game', { organiserSecret: ({ privateState }) => [privateState, privateState.organiserSecret] });

// ------------------------------------------------------------------ what has been done
const journalFile = join(values.dir, 'consumer-probe.json');
const resultsFile = join(values.dir, 'consumer-probe-results.json');
const journal = existsSync(journalFile) ? readJson(journalFile) : { network: values.network, started: new Date().toISOString(), done: {} };
// For each step: the DUST coins its fee is to be paid with once the first number proved too few, and each try that was over.
journal.spends ??= {};
journal.over ??= {};
// The game's organiser secret and the draws' seeds: throwaway, for a throwaway contract, kept so a
// run can go on after stopping.
journal.organiserSecret ??= hex(webcrypto.getRandomValues(new Uint8Array(32)));
journal.seed1 ??= hex(webcrypto.getRandomValues(new Uint8Array(32)));
journal.seed2 ??= hex(webcrypto.getRandomValues(new Uint8Array(32)));
const save = () => writeFileSync(journalFile, jsonText(journal), { mode: 0o600 });
save();

// The most DUST coins a fee can be paid with (deploy/scripts/patch-dust-two-spends.mjs), and what one more is worth:
// measured on 3 Dec 2026, a coin adds about 2.3 ms to dismiss and 3 KB, which is 6.0 ms of allowance.
const MOST_SPENDS = 8;
const MS_A_COIN = 3.6;
const round3 = (x) => Math.round(x * 1000) / 1000;
/** What a transaction is made of, besides what describeTx reads: its calls and the NIGHT the wallet put in. */
const shapeOf = (handle) => {
  try {
    const tx = typeof handle.deserialize === 'function' ? handle.deserialize({ v9: Transaction }) : handle;
    const d = { calls: 0, nightInputs: 0, nightOutputs: 0, dustRegistrations: 0 };
    for (const intent of tx.intents.values()) {
      d.calls += intent.actions?.length ?? 0;
      d.dustRegistrations += intent.dustActions?.registrations?.length ?? 0;
      for (const offer of [intent.guaranteedUnshieldedOffer, intent.fallibleUnshieldedOffer]) {
        d.nightInputs += offer?.inputs?.length ?? 0;
        d.nightOutputs += offer?.outputs?.length ?? 0;
      }
    }
    return d;
  } catch { return {}; }
};

const KINDS = ['nobody', 'a contract', 'a wallet'];
const kindName = (k) => KINDS[Number(k)] ?? `kind ${k}`;

// One proof at a time among the processes sharing NIGHTCAST_PROOF_LOCK (the team's operators share the
// proof server, and one proof can take 5 GB): the same file and the same rule as runtime.mjs.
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
    log: values.log, saveDir: values.dir, dustSpends: Number(values['dust-spends']), dustWait: Number(values['dust-wait']), stall: Number(values.stall),
    openWait: Number(values['open-wait']), lead: Number(values.lead), leadLink: Number(values['lead-cross']), proofContainer: values['proof-container'],
  }, async ({ session, wallet, providers: base, readState, me, meBytes, l0, call, stamp, lead, leadLink: leadCross, alive, coinsNow, coinsText, setSpends }) => {
    const baseSpends = Math.max(1, Math.min(MOST_SPENDS, Number(values['dust-spends']) || 3));
    const fee = l0.requestFee;
    const funding = night(values.fund);
    if (funding < 2n * fee) throw new Error(`--fund ${values.fund} is less than two fees (${tn(2n * fee)})`);
    const holds = await coinsNow();
    say(`wallet ${me}: ${coinsText(holds)}`);
    // The game's funding, the wallet's own request, and something left over for change.
    const needs = funding + 2n * fee + 1_000_000n;
    if (!journal.done.fund && holds.night < needs) throw new Error(`the wallet holds ${tn(holds.night)} and the probe needs about ${tn(needs)}: send it some tNIGHT (its address is above) and run this again`);
    say(`the deployed threshold contract's settings: slack ${l0.slack} s, epoch ${l0.epochSecs} s, answering time ${l0.answerSecs} s, fee ${tn(fee)}, ${l0.maxPending} requests open at once`);

    // Each call's proofs timed, and each transaction looked at as it is sent.
    let proving = 0, sentTx;
    const registry = await nodeZkConfigRegistry(OUT);
    const prover = httpClientProofProvider({ url: session.config.proofServer, zkConfigProvider: registry, timeout: 60 * 60_000 });
    const proofProvider = new Proxy(prover, {
      get: (t, k) => {
        const v = t[k];
        if (typeof v !== 'function') return v;
        return (...a) => lockedProof(async () => { const s = Date.now(); alive(); try { return await v.apply(t, a); } finally { proving += Date.now() - s; alive(); } }, alive);
      },
    });
    const midnightProvider = new Proxy(base.midnightProvider, {
      get: (t, k) => {
        const v = t[k];
        if (typeof v !== 'function') return v;
        if (k !== 'submitTx') return v.bind(t);
        return async (tx, ...rest) => { try { sentTx = { ...describeTx(tx), ...shapeOf(tx) }; } catch { /* left out */ } return v.call(t, tx, ...rest); };
      },
    });
    // The chain's own parameters, as the wallet gets them with each fee it works out.
    const facade = wallet.wallet;
    let chainParams, lastLook;
    if (facade.dust?.balanceTransactions) {
      const inner = facade.dust.balanceTransactions.bind(facade.dust);
      facade.dust.balanceTransactions = async (...a) => {
        const r = await inner(...a);
        chainParams = r?.blockData?.ledgerParameters ?? chainParams;
        return r;
      };
    }
    /** What the chain makes of a transaction about to be sent: its size, its time to dismiss, and the wallet's own check of it. */
    const look = async (tx) => {
      const d = {};
      try {
        const ltx = facade.accept ? facade.accept(tx) : tx;
        d.bytes = ltx.serialize().length;
        d.allowedMs = Math.max(15, round3(d.bytes * 0.002));
        if (chainParams) { const c = ltx.cost(chainParams); d.ms = round3(Number(c.computeTime > c.readTime ? c.computeTime : c.readTime) / 1e9); }
      } catch { /* left out */ }
      if (!facade.validateTransaction) return d;
      try {
        await facade.validateTransaction(tx, { flags: { enforceBalancing: true, verifySignatures: true, enforceLimits: true } });
        d.check = 'passes';
      } catch (e) {
        const text = errorText(e);
        const m = /would take ([\d.]+)\s*ms to dismiss[\s\S]*?size of (\d+) bytes[\s\S]*?at most ([\d.]+)\s*ms/.exec(text);
        if (m) Object.assign(d, { check: 'over', ms: Number(m[1]), bytes: Number(m[2]), allowedMs: Number(m[3]) });
        else Object.assign(d, { check: 'other', checkSays: text.slice(0, 300) });
      }
      alive();
      return d;
    };
    // A transaction that is over its allowance is not sent: the node would refuse it, and the step is tried again with more coins.
    const sendOn = facade.submitTransaction.bind(facade);
    facade.submitTransaction = async (tx, ...rest) => {
      lastLook = await look(tx).catch(() => undefined);
      if (lastLook?.check === 'over') throw new Error('over its allowance: not sent');
      return sendOn(tx, ...rest);
    };
    /** Providers for one of the two contracts; `modules`: the compiled code of the contracts it calls, by address. */
    const providersFor = (c, modules = {}) => ({
      ...base,
      zkConfigProvider: new NodeZkConfigProvider(c.dir, { verify: 'require-if-present' }),
      proofProvider,
      midnightProvider,
      contractModuleProvider: { resolve: (a) => (modules[String(a)] ? () => modules[String(a)] : undefined) },
    });

    const ledgerAt = async (c, address) => {
      const s = await readState(address);
      alive();
      return s ? c.mod.ledger(StateValue.decode(s.data.state.encode())) : null;
    };
    /** Wait until the indexer shows what a transaction did. */
    const until = async (look, what, ms = 180_000) => {
      const end = Date.now() + ms;
      for (;;) {
        const got = await look().catch(() => undefined);
        if (got) return got;
        if (Date.now() > end) throw new Error(`the chain did not show ${what} within ${ms / 1000} s`);
        await sleep(5_000);
      }
    };
    /** A contract's tNIGHT (STAR), as the indexer has it: asked again a few seconds apart until two answers agree. */
    const balanceOf = async (address) => {
      const raw = unshieldedToken().raw;
      const once = async () => {
        const balances = await base.publicDataProvider.queryUnshieldedBalances?.(address).catch(() => null);
        alive();
        if (balances) return balances.filter((b) => b.tokenType === raw).reduce((t, b) => t + BigInt(b.balance), 0n);
        const state = await readState(address);
        if (!state) throw new Error(`no contract at ${address}`);
        let total = 0n;
        for (const [token, amount] of state.balance ?? new Map()) if (token.tag === 'unshielded' && token.raw === raw) total += BigInt(amount);
        return total;
      };
      let last = await once();
      for (let i = 0; i < 6; i++) {
        await sleep(10_000);
        const now = await once();
        if (now === last) return now;
        last = now;
      }
      return last;
    };

    /**
     * One step: done once, and remembered with what the transaction looked like to the ledger's limits. If the
     * wallet's check finds it over its time allowance it isn't sent, and the step is tried again with more coins.
     */
    const step = async (key, what, circuit, send, more) => {
      if (journal.done[key]) { say(`done already: ${what}`); return journal.done[key]; }
      for (;;) {
        const n = journal.spends[key] ?? baseSpends;
        setSpends(n);
        const started = Date.now();
        proving = 0;
        sentTx = undefined;
        lastLook = undefined;
        let r;
        try {
          // Midnight.js rewords a provider's failure, so the one thrown here is reworded for `call`: said this way it
          // is not tried again as it is (each try books DUST coins) and not kept as a transaction the node refused.
          r = await call(n === baseSpends ? what : `${what} (the fee paid with ${n} DUST coins)`, circuit, async () => {
            try { return await send(); } catch (e) {
              // One that landed and failed on chain fails the same way again, and each try pays its fee.
              if (/recorded on chain with status|FailFallible|FailEntirely/.test(errorText(e))) throw new Error(`it landed and failed on chain, so it isn't sent again: ${errorText(e).slice(0, 700)}`);
              if (lastLook?.check !== 'over') throw e;
              throw new Error(`isn't sent: it would take ${lastLook.ms} ms to dismiss, and its ${lastLook.bytes} bytes allow ${lastLook.allowedMs} ms`);
            }
          });
        } catch (e) {
          if (lastLook?.check !== 'over') throw e;
          const used = sentTx?.dustSpends ?? n;
          const tries = (journal.over[key] ??= []);
          tries.push({ dustSpends: used, ms: lastLook.ms, allowedMs: lastLook.allowedMs, bytes: lastLook.bytes, calls: sentTx?.calls, nightInputs: sentTx?.nightInputs, nightOutputs: sentTx?.nightOutputs });
          save();
          if (used < n) throw new Error(`${what}: ${n} DUST coins were asked for and the wallet paid with ${used}. If the wallet has that many with DUST in them, the dust wallet installed here still stops at 4: run node deploy/scripts/patch-dust-two-spends.mjs in the checkout, then this again`);
          const needed = used + Math.ceil((lastLook.ms - lastLook.allowedMs + 1) / MS_A_COIN);
          if (needed > MOST_SPENDS || tries.length > 4) throw new Error(`${what} can't be sent: with ${used} DUST coins it would take ${lastLook.ms} ms to dismiss and its ${lastLook.bytes} bytes allow ${lastLook.allowedMs} ms; it would need about ${needed} coins, and ${MOST_SPENDS} is the most`);
          journal.spends[key] = needed;
          save();
          say(`  not sent: with ${used} DUST coins it would take ${lastLook.ms} ms to dismiss, and its ${lastLook.bytes} bytes allow ${lastLook.allowedMs} ms. A coin more is worth about ${MS_A_COIN} ms: trying again with ${needed}`);
          continue;
        }
        const row = {
          what, time: new Date().toISOString(), txId: r.public?.txId, seconds: Math.round((Date.now() - started) / 1000), provingSeconds: Math.round(proving / 100) / 10,
          tx: sentTx, chain: lastLook, ...(more ? await more(r) : {}),
        };
        journal.done[key] = row;
        save();
        return row;
      }
    };

    const organiserSecret = fromHex(journal.organiserSecret);
    const seed1 = fromHex(journal.seed1), seed2 = fromHex(journal.seed2);
    const refundTo = { bytes: meBytes };
    const bucketOf = (at) => (at + l0.answerSecs) / l0.answerSecs;

    // ---------------------------------------------------------------- 1. the two contracts
    const dO = await step('deployNetwork', 'deploy the stand-in network contract (requestFor, valueFor and the committee\'s stand-in)', 'deploy', async () => {
      const d = await deployContract(providersFor(O), {
        compiledContract: O.compiled, privateStateId: O.id, initialPrivateState: {},
        args: [l0.slack, l0.epochSecs, l0.answerSecs, fee, l0.maxPending, BigInt(Math.floor(Date.now() / 1000))],
      });
      return { public: d.deployTxData.public };
    }, (r) => ({ address: String(r.public.contractAddress) }));
    const oAddr = dO.address;
    const oBytes = { bytes: encodeContractAddress(oAddr) };
    const modules = { [oAddr]: O.mod };

    const dG = await step('deployGame', 'deploy the stand-in game, pointing at it', 'deploy', async () => {
      const d = await deployContract(providersFor(G, modules), {
        compiledContract: G.compiled, privateStateId: G.id, initialPrivateState: { organiserSecret },
        args: [oBytes, oBytes, fee, G.mod.pureCircuits.organiserCommitmentOf(organiserSecret)],
      });
      return { public: d.deployTxData.public };
    }, (r) => ({ address: String(r.public.contractAddress) }));
    const gAddr = dG.address;
    const gBytes = { bytes: encodeContractAddress(gAddr) };
    say(`network stand-in ${oAddr}, game stand-in ${gAddr}`);

    await until(async () => (await readState(oAddr)) && (await readState(gAddr)), 'the two contracts');
    const oh = await findDeployedContract(providersFor(O), { contractAddress: oAddr, compiledContract: O.compiled, privateStateId: O.id, initialPrivateState: {} });
    const gh = await findDeployedContract(providersFor(G, modules), { contractAddress: gAddr, compiledContract: G.compiled, privateStateId: G.id, initialPrivateState: { organiserSecret } });

    // ---------------------------------------------------------------- 2. tNIGHT for the game
    await step('fund', `put ${tn(funding)} into the game`, 'fund', async () => gh.callTx.fund(funding));
    const asBig = (b) => ({ network: BigInt(b.network), game: BigInt(b.game) });
    /** A balance once the indexer shows it has moved on from `was` (it can be a block behind the contract's state); after a minute, whatever it shows. */
    const movedFrom = async (address, was) => {
      let v = await balanceOf(address);
      for (let i = 0; i < 5 && v === was; i++) v = await balanceOf(address);
      return v;
    };

    // ---------------------------------------------------------------- 3. the request, across contracts
    const tag1 = G.mod.pureCircuits.drawAlpha(gBytes, 1n, seed1);
    const expected1 = O.mod.pureCircuits.requestIdOf(oBytes, 0n, O.mod.pureCircuits.requesterOf(1n, gBytes.bytes), tag1);
    if (!journal.done.ask && (await ledgerAt(G, gAddr)).asked.member(1n)) {
      // It landed in a run that stopped before it could be written down.
      journal.done.ask = { what: 'ask (found on the chain: it landed in a run that stopped before noting it)', id: hex((await ledgerAt(G, gAddr)).asked.lookup(1n)) };
      save();
    }
    // What both hold before the request, noted once the indexer shows the game's funding.
    if (!journal.done.ask && !journal.balancesBefore) {
      await until(async () => (await balanceOf(gAddr)) >= funding, 'the game\'s tNIGHT', 300_000);
      journal.balancesBefore = { network: await balanceOf(oAddr), game: await balanceOf(gAddr) };
      save();
    }
    const asked = await step('ask', `ask: the game asks the network contract for draw 1's value and pays the fee (${tn(fee)}), in one transaction`, 'ask', async () => {
      const at = stamp(leadCross);
      return gh.callTx.ask(1n, seed1, at, bucketOf(at), refundTo);
    }, (r) => ({ id: hex(r.private.result) }));
    const id1 = fromHex(asked.id);
    await until(async () => (await ledgerAt(G, gAddr)).asked.member(1n) && (await ledgerAt(O, oAddr)).requests.member(id1), 'the request');
    if (!journal.afterAsk) {
      const ol = await ledgerAt(O, oAddr);
      // Without a note of the balances before (the request landed in a run that stopped first), the fee can't be judged.
      const b = journal.balancesBefore ? asBig(journal.balancesBefore) : undefined;
      const after = { game: b ? await movedFrom(gAddr, b.game) : await balanceOf(gAddr), network: await balanceOf(oAddr) };
      journal.afterAsk = {
        callerKind: Number(ol.lastCallerKind), caller: hex(ol.lastCaller), callerIsTheGame: hex(ol.lastCaller) === hex(gBytes.bytes),
        idAsPredicted: asked.id === hex(expected1), balances: { before: b, after },
        feeMoved: b ? after.network === b.network + fee && after.game === b.game - fee : null,
      };
      save();
    }
    const a = journal.afterAsk;
    say(`  the network contract was told its caller was ${kindName(a.callerKind)}${a.callerIsTheGame ? ': the game' : ` (${a.caller}), NOT the game's address`}`);
    say(`  request id ${asked.id}: ${a.idAsPredicted ? 'the one the game\'s address, the counter and the tag give' : `NOT the predicted ${hex(expected1)}`}`);
    if (a.balances.before) say(`  balances: network contract ${tn(a.balances.before.network)} -> ${tn(a.balances.after.network)}, game ${tn(a.balances.before.game)} -> ${tn(a.balances.after.game)}: ${a.feeMoved ? 'the fee moved from the game to the network contract' : 'NOT the fee from the game to the network contract'}`);
    else say(`  balances now: network contract ${tn(a.balances.after.network)}, game ${tn(a.balances.after.game)} (no note of them before the request, so the fee isn't judged)`);

    // ---------------------------------------------------------------- 4. a wallet, directly
    // On 3 Dec 2026 this landed and failed on chain three times running (FailFallible). A finding, not a reason to stop.
    const direct = journal.directFailed ? undefined : await step('direct', 'requestFor from the wallet itself (it pays the fee)', 'requestFor', async () => {
      const at = stamp(lead);
      return oh.callTx.requestFor(1n, tag1, at, bucketOf(at), refundTo);
    }, async (r) => {
      const id = hex(r.private.result);
      const ol = await until(async () => { const l = await ledgerAt(O, oAddr); return l.requests.member(fromHex(id)) && hex(l.lastRequest) === id ? l : undefined; }, 'the wallet\'s request');
      return {
        id, callerKind: Number(ol.lastCallerKind), caller: hex(ol.lastCaller), callerIsTheWalletAddress: hex(ol.lastCaller) === hex(meBytes),
        requester: hex(ol.requests.lookup(fromHex(id)).requester), gameRequester: hex(O.mod.pureCircuits.requesterOf(1n, gBytes.bytes)),
      };
    }).catch((e) => {
      if (!/landed and failed on chain/.test(errorText(e))) throw e;
      journal.directFailed = { error: errorText(e).slice(0, 700), tx: sentTx, chain: lastLook };
      save();
      return undefined;
    });
    if (!direct) say(`  a wallet calling requestFor directly: it landed and failed on chain (${journal.directFailed.error.match(/status '(\w+)'/)?.[1] ?? 'see the results file'}). In memory such a call's caller is nobody; the chain may see another`);
    else say(`  a wallet calling directly is recorded as ${kindName(direct.callerKind)}${direct.callerKind === 2 ? (direct.callerIsTheWalletAddress ? ': its own address' : ` (${direct.caller}), not its unshielded address`) : ''}; its requester id ${direct.requester === direct.gameRequester ? 'IS THE SAME AS the game\'s' : 'differs from the game\'s'}`);

    // ---------------------------------------------------------------- 5 and 6. the value, across contracts
    if (!journal.done.fulfil && (await ledgerAt(O, oAddr)).requests.lookup(id1).status === O.mod.Status.fulfilled) { journal.done.fulfil = { what: 'fulfil (found on the chain)' }; save(); }
    await step('fulfil', 'fulfil: the stand-in for the committee gives the request its value', 'fulfil', async () => oh.callTx.fulfil(id1));
    const value = hex((await until(async () => { const q = (await ledgerAt(O, oAddr)).requests.lookup(id1); return q.status === O.mod.Status.fulfilled ? q : undefined; }, 'the value')).output);
    if (!journal.done.take && (await ledgerAt(G, gAddr)).drawn.member(1n)) { journal.done.take = { what: 'take (found on the chain)' }; save(); }
    await step('take', 'take: the game reads the value from the network contract, in one transaction', 'take', async () => gh.callTx.take(1n), (r) => ({ value: hex(r.private.result) }));
    const kept = hex((await until(async () => { const l = await ledgerAt(G, gAddr); return l.drawn.member(1n) ? l : undefined; }, 'the game\'s value')).drawn.lookup(1n));
    journal.afterTake = { networkValue: value, gameValue: kept, same: value === kept };
    save();
    say(`  the game holds ${kept}: ${value === kept ? 'the network contract\'s value' : `NOT the network contract's ${value}`}`);

    // ---------------------------------------------------------------- 7. the fee left to the sender
    if (!journal.senderPaid) {
      if ((await ledgerAt(G, gAddr)).asked.member(2n)) journal.senderPaid = { accepted: true, note: 'found on the chain' };
      else {
        const b = { network: await balanceOf(oAddr), game: await balanceOf(gAddr) };
        try {
          const row = await step('askPaidBySender', 'askPaidBySender: the same request for draw 2, the fee left to the sender', 'askPaidBySender', async () => {
            const at = stamp(leadCross);
            return gh.callTx.askPaidBySender(2n, seed2, at, bucketOf(at), refundTo);
          });
          await until(async () => (await ledgerAt(G, gAddr)).asked.member(2n), 'the second request');
          const after = { network: await movedFrom(oAddr, b.network), game: await balanceOf(gAddr) };
          journal.senderPaid = { accepted: true, txId: row.txId, tx: row.tx, senderPaidTheFee: after.network === b.network + fee && after.game === b.game };
        } catch (e) {
          journal.senderPaid = { accepted: false, error: errorText(e) };
        }
      }
      save();
    }
    say(`  the fee left to the sender: ${journal.senderPaid.accepted ? `accepted${journal.senderPaid.senderPaidTheFee === false ? ', but the balances are NOT what that should give' : ''}` : `refused (${journal.senderPaid.error.slice(0, 200)})`}`);

    // ---------------------------------------------------------------- the verdict
    const t = journal.afterTake;
    const good = a.callerKind === 1 && a.callerIsTheGame && a.idAsPredicted && a.feeMoved !== false && t.same && (!direct || direct.requester !== direct.gameRequester);
    journal.verdict = good
      ? `PASS: a contract asked the network contract for a value and paid the fee in one transaction, was recorded as the caller, and read the value back in another${direct ? '' : '. (A wallet calling requestFor directly failed on chain: wallets keep to `request`.)'}`
      : `CHECK: it ran, but ${[
        a.callerKind !== 1 || !a.callerIsTheGame ? 'the caller recorded was not the game' : '',
        !a.idAsPredicted ? 'the request id was not the predicted one' : '',
        a.feeMoved === false ? 'the balances are not what the fee should give' : '',
        !t.same ? 'the game\'s value is not the network contract\'s' : '',
        direct && direct.requester === direct.gameRequester ? 'a wallet got the game\'s requester id' : '',
      ].filter(Boolean).join('; ')}`;
    journal.finished = new Date().toISOString();
    save();
  });
};

// A sent transaction in one line: by the chain's parameters where the wallet's check gave them, else as ops.mjs prices it.
const txLine = (row) => {
  const d = row.tx, c = row.chain;
  if (!d && !c) return 'no transaction details';
  const made = d?.calls === undefined ? '' : `${d.calls} call${d.calls === 1 ? '' : 's'}, ${d.nightInputs} NIGHT in and ${d.nightOutputs} out, `;
  const time = c?.ms !== undefined ? `${c.ms} ms to dismiss of ${c.allowedMs} ms allowed (the chain's parameters)` : `priced at ${d?.pricedMs ?? '?'} ms of ${d?.allowedMs ?? '?'} ms allowed (default parameters: low by about 5 ms on Preprod)`;
  return `${made}${(c?.bytes ?? d?.bytes)?.toLocaleString('en') ?? '?'} bytes, ${d?.dustSpends ?? '?'} DUST coins, ${time}`;
};
try {
  await main();
} catch (e) {
  // The failing call has said why already: one line here, not a stack trace.
  say(`stopped: ${errorText(e)}`);
  journal.verdict ??= `STOPPED: ${errorText(e)}`;
  process.exitCode = 1;
}
// What to send on: no secrets in it.
const { organiserSecret: _o, seed1: _s1, seed2: _s2, ...results } = journal;
writeFileSync(resultsFile, jsonText(results));
say('');
say('== consumer probe');
for (const key of ['deployNetwork', 'deployGame', 'fund', 'ask', 'direct', 'fulfil', 'take', 'askPaidBySender']) {
  const row = journal.done[key];
  if (row) say(`${key}: ${row.seconds === undefined ? 'found on the chain' : `${row.seconds} s (proofs ${row.provingSeconds} s); ${txLine(row)}`}`);
  else if (journal.over[key]?.length) say(`${key}: not sent`);
  for (const t of journal.over[key] ?? []) say(`    not sent with ${t.dustSpends} DUST coins: ${t.ms} ms to dismiss, ${t.allowedMs} ms allowed at ${t.bytes?.toLocaleString('en')} bytes${t.nightInputs === undefined ? '' : ` (${t.calls} call${t.calls === 1 ? '' : 's'}, ${t.nightInputs} NIGHT in, ${t.nightOutputs} out)`}`);
}
if (journal.afterAsk) say(`caller of a contract's request: ${kindName(journal.afterAsk.callerKind)}${journal.afterAsk.callerIsTheGame ? ' (the game)' : ''}; of a wallet's: ${journal.done.direct ? kindName(journal.done.direct.callerKind) : journal.directFailed ? 'the call landed and failed on chain' : 'not reached'}`);
if (journal.senderPaid) say(`fee left to the sender: ${journal.senderPaid.accepted ? 'accepted' : 'refused'}`);
say(journal.verdict);
say(`written to ${resultsFile}${journal.finished ? '' : '. Run it again to go on from where it stopped'}`);
// A stop asked for by the runtime (code 75) has already left; anything else leaves here.
process.exit(process.exitCode ?? 0);
