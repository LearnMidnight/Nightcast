# Nightcast PQ: the deployable single-oracle contract

A hash-based single-oracle VRF for Midnight, on ledger 9 (Compact 0.36.1). It is the research
prototype in [`pq/`](../../pq/) brought to today's compiler so it can be deployed; the construction,
circuits and ledger are unchanged:

```
key    = SHA-256(pad16("ncpq:key:v0") || sk)            registered on chain
output = SHA-256(pad16("ncpq:out:v0") || sk || id)      proved in fulfil, sk stays private
```

Fees, bonds, key rotation and the operator work as in Nightcast v1. The oracle names its payout
address when it accepts its key; for LunaSpin that is the oracle's own wallet, so request fees come
back round instead of leaving for a treasury.

> **Quantum-ready, not quantum-safe.** The construction has no discrete logarithm, so a quantum
> computer couldn't recover the oracle's secret from its key. But the proof that carries each answer is
> still a Midnight proof on BLS12-381. See [docs/PQ.md](../../docs/PQ.md). Not audited.

| File | What it is |
|---|---|
| [`src/nightcast-pq.compact`](src/nightcast-pq.compact) | The contract |
| [`check/check.mjs`](check/check.mjs) | In-memory checks: the construction against `pq/src/vrf.ts` and `pq/test-vectors.json`, keys, requests, answers, fees, expiry, the bond, key rotation, the operator, and the contract's balance after every step |
| [`check/run.sh`](check/run.sh) | Compiles with proving keys (prints each circuit's key sizes) and runs the check |

## Run it

From the repository root, after `npm ci` and `(cd network && npm install)`, with Compact 0.36.1:

```bash
COMPACTC='compact compile' bash network/pq-oracle/check/run.sh      # SKIP_ZK=1 to skip the keys
```

CI runs it in [`.github/workflows/pq-oracle.yml`](../../.github/workflows/pq-oracle.yml).

## Tools (`ops/`)

| Script | What it does |
|---|---|
| [`ops/keys.mjs`](ops/keys.mjs) `init --dir <dir>` | The oracle, operator and requester secrets (32 bytes each, mode 600, never overwritten) |
| [`ops/deploy.mjs`](ops/deploy.mjs) `offline` / `deploy` | Builds and checks every deploy transaction without sending; or deploys, locks and checks on chain, and writes the record |
| [`ops/pq.mjs`](ops/pq.mjs) `accept-key`, `bond`, `withdraw`, `request`, `status` | One-off actions. `accept-key` pays fees to the oracle's own wallet unless `--payout` says otherwise; `request` waits for the answer and, with the oracle secret at hand, checks it |
| [`ops/oracle.mjs`](ops/oracle.mjs) | The oracle: answers pending requests under its key, oldest deadline first; expires late ones (refunding the requester); optionally keeps the bond topped up; writes a status file |
| [`vm/pq-vm.sh`](vm/pq-vm.sh), run as [`vm/pq-preview.sh`](vm/pq-preview.sh) or [`vm/pq-preprod.sh`](vm/pq-preprod.sh) | The same on the VM, on Preview or Preprod: compile, keys, the oracle's wallet and funding, offline, deploy, accept-key, bond, oracle-start/stop/log, request, status; the request service (below); and services-install/-status/-remove, which run both as system services. Each network has its own folder for keys, wallets, the record and logs; both use one compiled build |
| [`vm/mcp-test.mjs`](vm/mcp-test.mjs) | A request through the request service the way LunaSpin's site asks (`nightcast_request_random`, then `nightcast_check_request` until answered), timed |

## On Preview (the order)

```bash
bash network/pq-oracle/vm/pq-preview.sh compile
bash network/pq-oracle/vm/pq-preview.sh keys
bash network/pq-oracle/vm/pq-preview.sh oracle-wallet
bash network/pq-oracle/vm/pq-preview.sh fund 200
bash network/pq-oracle/vm/pq-preview.sh offline
bash network/pq-oracle/vm/pq-preview.sh deploy
bash network/pq-oracle/vm/pq-preview.sh accept-key
bash network/pq-oracle/vm/pq-preview.sh bond 20
bash network/pq-oracle/vm/pq-preview.sh oracle-start
bash network/pq-oracle/vm/pq-preview.sh request
```

`accept-key` comes before `bond`: the contract takes bond only for an active key.

First run, 21 Dec 2026: contract `e975193a…b0c1`, deployed and locked in two transactions; the key
accepted (24 s) and 20 slots of bond (19 s); the first request sent in 27 s and answered 52 s after it
started, its value checked against the oracle's secret.

## On Preprod (the order)

The same contract, from the same build, with our own node and indexer (Blockfrost closes Midnight
Preprod on 30 Dec 2026). Its folder is `/root/nightcast-secrets/pq-preprod`, inside the backups; the
paying wallet is the retired Starfall v2 oracle wallet.

```bash
bash network/pq-oracle/vm/pq-preprod.sh node-env
bash network/pq-oracle/vm/pq-preprod.sh keys
bash network/pq-oracle/vm/pq-preprod.sh oracle-wallet
bash network/pq-oracle/vm/pq-preprod.sh mcp-wallet
bash network/pq-oracle/vm/pq-preprod.sh fund 200
bash network/pq-oracle/vm/pq-preprod.sh fund-mcp 100
bash network/pq-oracle/vm/pq-preprod.sh deploy
bash network/pq-oracle/vm/pq-preprod.sh accept-key
bash network/pq-oracle/vm/pq-preprod.sh bond 20
bash network/pq-oracle/vm/pq-preprod.sh oracle-start
bash network/pq-oracle/vm/pq-preprod.sh mcp-start
bash network/pq-oracle/vm/pq-preprod.sh mcp-test
```

To keep them running for good, make them system services. `services-install` stops the two
background loops, then installs, enables and starts `nightcast-pq-oracle-preprod` and
`nightcast-pq-mcp-preprod`:

- they start at boot, after waiting up to 5 minutes for the proof server, and restart 15 s after
  any exit;
- they write to the same `oracle.log` and `mcp.log`;
- the proof server container is set to restart after a reboot too.

From then on, `oracle-start`/`-stop` and `mcp-start`/`-stop` start and stop the services, and
`services-remove` goes back to the loops.

```bash
bash network/pq-oracle/vm/pq-preprod.sh services-install
bash network/pq-oracle/vm/pq-preprod.sh services-status
```

## The request service

The Nightcast MCP server (`./nightcast mcp`, deploy/src/mcp) serves this contract when given its
record and its build:

```bash
./nightcast mcp --network preview --http 127.0.0.1:6351 --wallet <its wallet> \
  --requester <a pq-requester secret> --pq-record <record> --pq-build network/pq-oracle/check/out-pq
```

The tools are the same as for the classic contract (`nightcast_request_random`,
`nightcast_check_request`, `nightcast_derive`), so a site that uses them needs only the server's address.
The checks are this contract's: locked with exactly the build's circuits and verifier keys, the request
bound to the published oracle key, its id given by the purpose and seed, and answered. A server with its
own wallet sends the requests; caller-pays is not offered for this contract yet.

On Preview:

```bash
npm run build -w @nightcast/deploy
bash network/pq-oracle/vm/pq-preview.sh mcp-wallet
bash network/pq-oracle/vm/pq-preview.sh fund-mcp 100
bash network/pq-oracle/vm/pq-preview.sh mcp-start
bash network/pq-oracle/vm/pq-preview.sh mcp-test
```

## Next

LunaSpin's own test site against this request service on Preview; then a package anyone can download
and run: the compiled contract with its keys, a setup wizard, a library for the asking side.
