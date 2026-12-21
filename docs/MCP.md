# Nightcast for AI agents: the MCP server

`./nightcast mcp` makes Nightcast an [MCP](https://modelcontextprotocol.io) server. Any AI app or agent that speaks MCP can then get verifiable random values, and anyone can check them.

| Tool | What it does | Needs a wallet |
|---|---|---|
| `nightcast_about` | What Nightcast is, how to make a draw fair, and its limits | No |
| `nightcast_list_fingerprint` | The fingerprint of a list, to fix it before the draw | No |
| `nightcast_request_random` | Ask the oracle for a value, bound to a purpose and a seed | **Yes**: the server's on your own computer, the caller's own on a hosted server |
| `nightcast_check_request` | A request's status and answer, with the public checks | No |
| `nightcast_derive` | Turn an answer into an integer, a winner, several winners, an order, dice, a weighted pick or raw words | No |

A fair draw takes four calls:
1. `nightcast_list_fingerprint` with the entries;
2. `nightcast_request_random` with a purpose and the fingerprint as seed (publish the id now);
3. `nightcast_check_request` until it's fulfilled (usually within a minute or two);
4. `nightcast_derive` with the output and the same list.

Anyone can repeat steps 3 and 4 and get the same winner. The id check (with purpose and seed) shows the list was fixed before the answer existed.

**Test network only.** It runs against the Preprod deployment (`deployments/preprod.json`). The values are real randomness, but tNIGHT has no value, and Nightcast is unaudited. Each request costs the deployment's fee (0.1 tNIGHT on Preprod), which goes to the oracle: on your own computer your server's wallet pays it, and on a hosted server each caller pays its own ([caller-pays](CALLER-PAYS.md)).

## On your own computer (stdio)

This works for Claude desktop, Claude Code, Cursor and other apps that start an MCP server themselves. From your clone of the repo, with a Blockfrost project id saved (`./nightcast blockfrost save --network preprod`):

```json
{
  "mcpServers": {
    "nightcast": {
      "command": "/path/to/Nightcast/nightcast",
      "args": ["mcp", "--network", "preprod"]
    }
  }
}
```

That's read-only: check and derive work, and requests don't.

To make requests too, add a wallet with tNIGHT and a requester secret:

```json
"args": ["mcp", "--network", "preprod",
         "--wallet", "/home/you/nightcast-secrets/mcp-wallet.secret",
         "--requester", "/home/you/nightcast-secrets/mcp-requester.secret",
         "--proof-server-port", "6300"]
```

- The requests are made from that wallet and need a proof server; `./nightcast doctor` checks it.
- The server answers at once, and the wallet opens in the background (minutes the first time). Until then, `nightcast_request_random` says it isn't ready.
- stdout carries only the protocol; the log goes to stderr.

## Hosting it for agents anywhere (HTTP)

A hosted server holds no wallet: each caller pays for its own requests from its own Midnight wallet ([CALLER-PAYS.md](CALLER-PAYS.md)). The server needs a requester secret, which keeps each payer's request ids apart and moves no money, and a proof server, to prove the requests it prepares.

```bash
./nightcast mcp --network preprod --http 127.0.0.1:6350 --proxy-hops 1 \
  --requester ~/nightcast-secrets/mcp-requester.secret --proof-server-port 6300
```

Without `--requester` it is read-only: checks and derives only.

### Making a request on a hosted server

1. Call `nightcast_request_random` with `purpose`, your `seed` (for a fair draw, the list fingerprint) and `refund_address`, your own `mn_addr_...` on the network. It answers with the request id, the deadline, the fee, a time to send it before, the ledger era and the transaction: proven, unsealed, in hex. Nothing is on chain yet and nothing is paid.
2. Your wallet checks the transaction, balances it (adding the fee in NIGHT and the network fee in DUST), signs it and sends it:
   - with the Midnight DApp connector (Lace): `balanceUnsealedTransaction(tx)`, then `submitTransaction(...)` with what it returns. Check what the wallet shows: one Nightcast `request` call, the deployment's fee, nothing else;
   - on the command line: `./nightcast pay --network preprod --wallet <file> --era <era> --seed <seed> --tx <hex or @file>`. It checks the transaction against your copy of `deployments/preprod.json` (one `request` call on the contract, exactly the fee, a missed request refunded to your wallet or `--refund-to`, your seed) and shows what it would pay; add `--confirm` to pay and send.
3. Publish the id, then follow it with `nightcast_check_request` as usual. If the oracle misses the deadline, anyone can mark the request expired, and the contract pays the fee and the request's collateral to your refund address.

The same call within the same minute gets the same transaction back without proving again, so a retry is free.

### Running it

- **The address:** `POST /mcp` takes one JSON-RPC message and answers with JSON (MCP's Streamable HTTP transport, without sessions or event streams). `GET /health` reports `{ ok, network, contract, canRequest, payment, version }` (`payment` is `caller`, `server` or `none`), how many times the contract has been read (`stateReads`), the day's requests to Blockfrost (`blockfrost`) and, on a private server with a wallet, the wallet's `address` and `night` balance.
- **Checks share one read.** Every `nightcast_check_request` within 15 seconds is answered from one read of the contract (`NIGHTCAST_STATE_CACHE_SECS`; 0 turns it off), so an answer can show up to 15 seconds late. It keeps a busy server inside a Blockfrost project's daily request limit ([Preprod guide, step 8](preprod-guide.md#8-get-a-blockfrost-project-id)).
- **Limits:** they share the server's time and proof server fairly; no limit protects money, because the server spends none.
  - prepared requests: 30 an hour per client (`--prepares-per-hour`); a retry within the minute, a failed proof or a busy answer doesn't count;
  - proofs: 2 at once and 8 waiting; beyond that a caller is told the server is busy;
  - 60 calls a minute per client;
  - 20 calls being answered at once;
  - 64 kB per message.
- **Origins:** browser pages on other sites are refused. `--origins https://a.example,https://b.example` allows some. Agents and AI apps send no Origin header and are always allowed.
- **Behind a proxy:** bind to `127.0.0.1` and put a TLS proxy in front. `--proxy-hops <n>` says how many proxies of yours stand in front (usually 1; `--trust-proxy` is the same as `--proxy-hops 1`), and the client for the limits is the address the outermost of them saw, from the end of `X-Forwarded-For`. IPv6 clients count per /64. Without it, every call counts against the proxy's address. For Caddy:

  ```
  handle /nightcast/* {
      uri strip_prefix /nightcast
      reverse_proxy 127.0.0.1:6350
  }
  ```

- **Restarts:** the server keeps nothing between runs that a restart could lose: a prepared request stays valid for its caller to send. It exits with code 75 when Blockfrost refuses the project for its request limit (the restarted server then waits until Blockfrost lets it back in), and a private server with a wallet also when the wallet stops following the chain. Run it under systemd with `Restart=always`:

  ```ini
  [Unit]
  Description=Nightcast MCP server
  After=network-online.target docker.service

  [Service]
  WorkingDirectory=/root/Nightcast
  ExecStart=/root/Nightcast/nightcast mcp --network preprod --http 127.0.0.1:6350 --proxy-hops 1 --requester /root/nightcast-secrets/mcp-requester.secret --proof-server-port 6300
  Restart=always
  RestartSec=10

  [Install]
  WantedBy=multi-user.target
  ```

**Someone has to answer.** Requests are answered by the Nightcast oracle (`./nightcast oracle`) for the deployment's published key. A hosted MCP server is only useful while that oracle is running too.

**A private server paid by its own wallet.** For programs on the same machine only, such as a site's own back end, `--wallet` with `--http` makes requests from that wallet, as over stdio, with the request limits `--per-hour` (default 6 per client) and `--per-day` (200 in all). It is accepted only on a loopback address (`127.0.0.1`) with no proxy in front; a server others can reach lets each caller pay.

**Use separate wallets.** A server's wallet must not be used by any other program at the same time (the oracle, a keeper), or they spend the same coins and one gets stuck.

## What a hosted server can and can't do

- **It can't choose the answer.** The answer is fixed by the purpose, the seed and the oracle's key, and the network checks the oracle's proof. With your own seed (a list fingerprint), the server can't steer anything; without one, it picks a random seed for you. Either way it doesn't know the answer in advance, unless it also holds the oracle's secret.
- **It can refuse to prepare a request.** You'll see it at once, and you've paid nothing: on a hosted server nothing is paid until your own wallet sends the transaction.
- **It can't make your wallet pay more.** Check the transaction before signing (`./nightcast pay` does): one `request` call on the contract in your copy of the deployment record, exactly its fee, refunding a miss to you, with your seed.
- **Everything is public:** purpose, seed, id and output. Never put secrets in them.
- **Ids are per payer on a hosted server.** Each refund address gets its own request ids, so two agents asking with the same purpose and seed get separate requests. On your own computer all requests come from your one requester. Either way, use a purpose that names your draw.

## Payment

Issue [#56](https://github.com/LearnMidnight/Nightcast/issues/56) asked for hosted servers to charge each caller. A hosted server now prepares each request and the caller's own wallet pays the fee to the contract in the same transaction; the server holds no wallet. [CALLER-PAYS.md](CALLER-PAYS.md) has the design, the alternatives considered and the checks.

## Serving Nightcast PQ

The same server serves a Nightcast PQ deployment (the single-operator post-quantum oracle,
[network/pq-oracle](../network/pq-oracle/README.md)) when given its record and its compiled contract:
`--pq-record <file> --pq-build <dir>`, with a `pq-requester` secret for `--requester`. The tools and
their answers are the same; `nightcast_check_request` runs that contract's checks. For now such a server
sends requests from its own wallet (on a loopback address) or only checks them; caller-pays is not
offered for it yet.
