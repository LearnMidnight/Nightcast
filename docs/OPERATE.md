# Running a Nightcast operator

This guide is for someone who has never used Midnight. By the end you will have an operator of the Nightcast threshold network running on your own machine, on Midnight's Preprod test network.

**What an operator is.** Nightcast gives Midnight apps random numbers that nobody can predict or bend. Each number is made by a committee of operators: a request goes to the committee, each operator answers with its part, and any *t* of the *n* parts together make the number (for example any 3 of 5). Fewer than *t* learn nothing and can't stop it. Operators put down a bond, are paid a share of each request's fee for answering in time, and lose some bond for staying silent. How it works in full: [THRESHOLD.md](THRESHOLD.md).

**What your operator does by itself**, once it is running:

- answers every request for its seat, within the answering time (100 minutes on Preprod);
- takes part in the ceremony that sets up each new committee (it is chosen in turn, nobody picks);
- collects what it has earned;
- and keeps the network moving: opening the next epoch, seating committees, finishing ceremonies, combining answers, settling requests. Anyone may send these, and every operator does, after a short random wait so they seldom send the same one.

You set it up once; after that it needs a machine that stays on.

## What you need

| | |
|---|---|
| A machine | Linux (or Windows with WSL 2, or a Mac) that stays on, with **4 CPU cores, 16 GB of memory** (one proof takes up to 5 GB) and 10 GB of free disk. A small cloud server is fine. |
| Docker | [Docker Engine](https://docs.docker.com/engine/install/) with Compose (`docker compose version` should answer). |
| A Blockfrost project | Free at [blockfrost.io](https://blockfrost.io): sign up, add a project, choose **Midnight Preprod**. You get a *project id*. It is how your operator reads the chain; keep it private. |
| tNIGHT | Test NIGHT from the [Preprod faucet](https://midnight-tmnight-preprod.nethermind.dev/): the bond (12 tNIGHT on the test contract) and about 100 more, which the wallet uses to make DUST, Midnight's fee resource. It's free. |
| A stake pool | Operators are Cardano stake pools: each one is backed by a pool on the contract's list. On Preprod the list holds **test pools**, whose keys the Nightcast team keeps: [ask to join the test](https://github.com/LearnMidnight/Nightcast/issues/new?template=join-preprod-test.yml) and one will vouch for your operator (step 5). You need no stake pool of your own to test. |

## 1. Get Nightcast and set it up

```bash
git clone https://github.com/LearnMidnight/Nightcast.git
cd Nightcast/network/threshold/docker
cp env.example .env
```

Open `.env` in a text editor and put your Blockfrost project id after `NIGHTCAST_BLOCKFROST_PROJECT_ID=`. Then build the operator (it takes some minutes the first time):

```bash
docker compose build
```

Every command below is run from this `docker` folder. Everything your operator keeps is in its `data` folder.

## 2. Download the proving keys

```bash
docker compose run --rm operator keys
```

This downloads the compiled contract and its proving keys (about 120 MB; 560 MB unpacked). It is refused unless it is exactly the file this repository names (its SHA-256 is in `network/threshold/releases/preprod.json`), and refused again unless every one of the contract's 18 circuits has the verifier key that is on chain. So a wrong or altered download can't be used.

## 3. Make your operator

```bash
docker compose run --rm operator init
```

This makes two secrets, in `data/operator`:

- `operator.secret`, your operator's key: it proves on chain that answers are yours;
- `wallet.secret`, your operator's own wallet: it pays the fees and receives what you earn.

It prints your **operator id** and your **wallet address** (`mn_addr_preprod1...`). Both are public.

> **Back up `data/operator` now**, somewhere off this machine, and keep it private. Anyone with those two files can act as your operator and take what it has earned. Lose them and your bond can't be taken back.

Send tNIGHT to the wallet address from the [faucet](https://midnight-tmnight-preprod.nethermind.dev/). Check it arrived:

```bash
docker compose run --rm operator wallet
```

**The first time a wallet opens it reads the chain's recent history: about an hour on Preprod** (53 minutes when measured on 1 Dec 2026). It prints a line every 30 seconds saying how far each part is (`Syncing: shielded 41.2% (...), unshielded done, dust 93.0% (...)`), then the wallet's NIGHT and DUST. It saves its place every 2 minutes, so it can be stopped (`Ctrl-C`) and run again. After that first time, opening the wallet takes about a minute.

New NIGHT starts making DUST as soon as the wallet sees it, but DUST builds up over time: the first fees can take an hour or so to be covered. The commands wait for it.

## 4. Register

```bash
docker compose run --rm operator register
```

This puts down the bond (the contract's minimum and 2 slots more: 12 tNIGHT on Preprod) and records your operator on chain. The first time, the wallet also splits its NIGHT so that each fee can be paid with three DUST coins, which Midnight's current ledger needs for the larger calls. With DUST already in the wallet it takes a minute or two; a wallet still waiting for its first DUST can take up to an hour.

## 5. Link your stake pool

Your operator takes its turn in committees once a stake pool on the contract's list vouches for it.

It takes two steps, so the pool's key never comes near the operator:

```bash
docker compose run --rm operator link --pool <the pool's public key, or its .vkey file>
```

This prints 32 bytes (as hex) for the pool's key to sign: they name this contract, your operator, and how long the signature is good for (24 hours; `--valid-hours 72` gives three days).

- **On Preprod (the test):** [ask to join the test](https://github.com/LearnMidnight/Nightcast/issues/new?template=join-preprod-test.yml) with your operator id from step 2. You are given a test pool's public key for the command above; post the 32 bytes it prints on the same issue, and the test pool's signature comes back. Add `--valid-hours 72`, so the signature is still good when the answer reaches you. None of these is a secret.
- **With a real pool:** sign the 32 bytes as raw bytes with the pool's Ed25519 key, wherever that key is kept.

Then:

```bash
docker compose run --rm operator link --signature <the 64-byte signature, as hex>
```

The signature is checked before anything is sent. Linking makes the largest proof (about 2 minutes, 5 GB of memory).

## 6. Start it

```bash
docker compose up -d
docker compose logs -f operator
```

(`Ctrl-C` leaves the log; the operator keeps running.) It starts on its own when the machine restarts, and when it loses the network it stops itself and is started again, carrying on from what the chain shows.

What you'll see in the log: `nothing to do: watching the chain` most of the time, then lines starting `ok` for each call it sends, with how long its proof took.

## Day to day

| To | Run |
|---|---|
| See your operator as the chain shows it: bond, earnings, seats, misses | `docker compose run --rm operator status` |
| See the wallet's NIGHT and DUST | `docker compose run --rm operator wallet` |
| Add bond (if you were fined below the minimum) | `docker compose run --rm operator topup --slots 2` |
| Collect earnings now (it does this by itself from 1 tNIGHT) | `docker compose run --rm operator claim` |
| Stop being chosen for new committees | `docker compose run --rm operator leave` |
| Take bond back (all of it: one epoch length after leaving) | `docker compose run --rm operator withdraw --slots 2` or `--all` |
| Send tNIGHT out of the operator's wallet | `docker compose run --rm operator send --to <address> --amount <tNIGHT>` |
| Stop the operator / start it again | `docker compose stop` / `docker compose up -d` |
| Update to a new version | `git pull`, then `docker compose build` and `docker compose up -d` |

`status` can be run while the operator runs. The others use the wallet, so they wait for the running operator, or ask you to stop it first (`docker compose stop operator`, then `up -d` afterwards). Earnings and withdrawn bond go to the operator's own wallet.

After `leave`, keep the operator running until its last committee has finished: a seat already held keeps its duties, and missing them still costs bond.

## Fines and pay, on Preprod

- A request's fee (0.5 tNIGHT) is shared by the seats that answered before its deadline.
- A seat that doesn't answer in time when too few did loses 1 slot of bond; one that misses more than 3 answering times in an epoch is stood down.
- A seat that doesn't finish its part of a ceremony loses 2 slots.
- An operator whose bond falls below the minimum (10 slots) is stood down; `topup`, then `register` again.

## If something goes wrong

- **`stalled: ... Stopping, to be started again`** in the log: the wallet lost the network. Docker starts it again; nothing to do.
- **`the wallet is behind the chain: stopping, to be started again`**: the wallet's view of DUST was behind the chain when it paid a fee. It starts again with a fresh view (about a minute) and carries on; nothing to do.
- **`DUST coins have been booked for over 4 hours ... stopping, to be started again`**: coins held by a transaction that can no longer land. Opening the wallet again frees them; Docker starts it again, nothing to do.
- **`waiting its turn to deal in epoch ...`**: dealers go one after another by position, so their calls don't refuse each other (each refused call still pays its fee). It deals as soon as the positions before it have finished, or at the time shown at the latest. Nothing to do.
- **`... another keeper's turn first`**: shared jobs (seating, finishing a ceremony, finalising and settling requests, opening an epoch) go to one operator first, chosen from the job and the operators' ids. The others step in a few minutes later only if it hasn't been done. Nothing to do.
- **`... this operator did that N minutes ago, so the chain's view here is behind: leaving it`**: the indexer is serving an old view of the chain and asked for something already done. The operator doesn't send it twice; it carries on when the view catches up. Nothing to do unless it lasts for hours (then check your Blockfrost project's status).
- **`proof server URL uses unencrypted http:// for non-loopback host 'proof-server'`** (Docker): the operator and its proof server talk over Docker's own network, which isn't published outside the machine. Nothing to do.
- **`waiting for DUST`**: the wallet needs more DUST for the next fee. It builds up from the wallet's NIGHT; more NIGHT makes it faster.
- **`402` or `Project Over Limit`**: your Blockfrost project has used its daily allowance (it resets at midnight UTC). Each operator should have its own project.
- **`the compiled contract here isn't the one on chain`**: run `keys` again.
- **`another process is using ...`**: the operator (or another command) is running: wait for it, or stop it first. `docker ps` shows what is running (a one-off command is listed as `...-operator-run-...`; `docker stop <its name>` stops it). A command stopped within the last 3 minutes can still show here: try again then.
- **`FATAL: Unable to initialize the API: disconnected from wss://rpc.midnight-preprod.blockfrost.io ... 1006:: Abnormal Closure`**, or lines starting `RPC-CORE:` that end the same way: Blockfrost's node closes one kind of connection, and the library that reports it calls that fatal. It isn't: the wallet carries on, and these appear at every start. Nothing to do.
- Anything else: `docker compose logs --tail 100 operator`, and open an issue with what it says. Never paste the contents of `.env` or of a `.secret` file.

## Without Docker

With Node.js 22, in the repository's top folder: `npm ci`, `npm run compact:fast -w @nightcast/contract` (needs the Compact compiler: see [Midnight's docs](https://docs.midnight.network)), `npm run build`, `cd network && npm install`. Run a proof server yourself (`docker run -p 127.0.0.1:6300:6300 midnightntwrk/proof-server:9.0.2 midnight-proof-server`), put your Blockfrost project id in `NIGHTCAST_BLOCKFROST_PROJECT_ID`, and use `node network/threshold/ops/nightcast-operator.mjs` in place of `docker compose run --rm operator` (the folder is `~/.nightcast-operator`; `run` should then be kept going by systemd or similar, started again when it ends with code 75).
