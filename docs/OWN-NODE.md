# Our own Preview node and indexer

Operators should read the chain from their own node, not a shared API ([DESIGN-PRINCIPLES.md](DESIGN-PRINCIPLES.md), section 2). This is how the threshold network's Preview operators on the VM read Preview from our own Midnight node and indexer on the Optiplex instead of Midnight's public ones.

## What runs where

- **Optiplex** (`/data/midnight-preview`, beside the Preprod stack in `/data/midnight-preprod`):
  - a Cardano Preview node, db-sync and PostgreSQL (the Midnight node reads Cardano through them);
  - the Midnight Preview node (archive), on `127.0.0.1:9945`;
  - the indexer, on `127.0.0.1:8089`.
- **The VM** reaches them over Tailscale, which carries only those two ports.
- Nothing is published beyond the Optiplex itself.

## 1. On the Optiplex: make it and start it

`network/node/preview/setup.sh` makes the Preview stack from the Preprod one that already works there. It changes only what differs:
- the network name (Cardano node, db-sync, the Midnight node's preset and chain spec, the indexer's network id);
- Cardano's security parameter (2160 for Preprod, 432 for Preview);
- the local ports (9945 and 8089);
- the Docker project, the folder, and new secrets.

It refuses if anything would still say Preprod, if a port would be open beyond the machine, or if the image has no Preview chain spec built in.

```
cd ~ && curl -fsSLO https://raw.githubusercontent.com/LearnMidnight/Nightcast/main/network/node/preview/setup.sh
bash setup.sh check      # what it would change, the image check, disk and memory; changes nothing
bash setup.sh make       # writes /data/midnight-preview (secrets in .env, mode 600, never shown)
bash setup.sh start
bash setup.sh status     # how far each part has got
```

Expect hours for the Cardano Preview node and db-sync, then the Midnight node and the indexer catching up. Preview's chain is much younger than Preprod's, so it is quicker and smaller than the Preprod sync was.

**Memory.** With both stacks running, watch `free -h`. The Preprod node is waiting for Midnight's 2.1.300 release, so its stack can be stopped while Preview catches up (`cd /data/midnight-preprod && docker compose stop -t 60`) and started again later.

## 2. Share the two ports with the VM

On the Optiplex, tailnet only (the same way as Preprod's 9944 and 8088):

```
sudo tailscale serve --bg --tcp 9945 tcp://127.0.0.1:9945
sudo tailscale serve --bg --tcp 8089 tcp://127.0.0.1:8089
tailscale serve status
```

Then, in the Tailscale admin console (Access controls), add the two ports to the VM's rule:

```
{"action": "accept", "src": ["tag:vm"], "dst": ["tag:node:9944,8088,9945,8089"]},
```

## 3. On the VM: check, switch on, restart the teams

```
bash /root/Nightcast-preview/network/threshold/vm/pnet.sh own-node check
bash /root/Nightcast-preview/network/threshold/vm/pnet.sh own-node on
bash /root/Nightcast-preview/network/threshold/vm/pnet.sh team-stop && bash /root/Nightcast-preview/network/threshold/vm/pnet.sh team-start
PNET=replay bash /root/Nightcast-preview/network/threshold/vm/pnet.sh team-stop && PNET=replay bash /root/Nightcast-preview/network/threshold/vm/pnet.sh team-start
```

- `check` refuses while our node is still syncing, or our indexer is more than 20 blocks behind Midnight's.
- `on` writes `/root/nightcast-preview/own-node.env`, which every `pnet.sh` command and every operator it starts reads.
- Each wallet reads the chain afresh from the new indexer the first time (its saved state is kept per indexer). Expect about 15 minutes per wallet.
- To go back: `own-node off`, and restart the teams.

The Preview settings come from `publicEndpoints` in `deploy/src/network.ts`: Midnight's own node and indexer, unless `NIGHTCAST_NODE_URL`/`NIGHTCAST_NODE_WS` or `NIGHTCAST_INDEXER_URL`/`NIGHTCAST_INDEXER_WS` name others.

## Not covered yet

- **Starfall v3's keeper** (Lunardraw) still reads Midnight's Preview indexer. Its CLI takes the same kind of settings, and can follow once this has run for a while.
- **A one-command operator install** (Docker Compose with the nodes included) is the next step towards "easy to run".
