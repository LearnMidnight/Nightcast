# Caller-pays: each agent pays for its own requests

A hosted Nightcast MCP server (`./nightcast mcp --http`) lets agents anywhere ask for verifiable random values. Each request costs the deployment's fee (0.1 tNIGHT on Preprod), paid to the Nightcast contract and on to the oracle, plus a network fee in DUST. With caller-pays, **the agent that asks pays, from its own Midnight wallet**. The server holds no wallet and spends nothing.

This is issue [#56](https://github.com/LearnMidnight/Nightcast/issues/56). How to run it and call it is in [MCP.md](MCP.md); this page is the design and why.

## How a request is paid

1. The agent calls `nightcast_request_random` with a purpose, a seed and its **refund address** (its own `mn_addr_...` on the network).
2. The server builds the contract call `request(tag, seed, deadline, refundTo)`, proves it with its proof server, and returns the request id and the transaction, **proven but unsealed**: no coins in it yet, no fee paid, not bound.
3. The agent's wallet checks it, then **balances** it (adds NIGHT for the request fee and DUST for the network fee from its own coins), signs it and submits it. With the Midnight DApp connector (Lace) that is `balanceUnsealedTransaction` then `submitTransaction`; on the command line, `./nightcast pay`.
4. The fee goes from the agent's wallet to the contract in that same transaction. If the oracle misses the deadline, anyone can mark the request expired and the contract pays the fee and the request's collateral to the refund address, the agent's own.

The server's part is the proof. That is the one step a light agent can't easily do, since it needs Nightcast's circuit files and a proof server. Everything that touches money happens in the agent's wallet.

## The approaches compared

| | A. Server prepares, caller's wallet pays (chosen) | B. Prepaid credit with the server | C. Pay per call with a payment receipt (x402-style) |
|---|---|---|---|
| Who holds money | Nobody but the caller and the contract | The server holds deposits | The server receives payments |
| Transactions per request | One | One per deposit, then the server's own per request | Two: the payment, then the server's request |
| What the server must remember | Nothing | A balance per caller, kept safely across restarts | Which payments it has already used |
| If the server stops or misbehaves | The caller loses nothing: an unsent request costs nothing, a sent one is the contract's business | Deposits are stuck with it | Payments made but not used are lost to the caller |
| Refunds | The contract pays the caller directly | The server must track and pay them | The server must track and pay them |
| Fits the design principles | Yes: no keys that hold value, the contract does the money | Adds an operator who holds other people's funds | Same, and a hot wallet on a public server |

**B** needs an account system, a ledger of balances that must survive restarts and a wallet on an internet-facing server holding other people's money. **C** needs the server to match a payment to a call; Midnight's unshielded transfers carry no memo, so it would need a payment contract of its own or a per-call address, and the server would still pay the request from its own wallet. Both make the server a custodian, which the [design principles](DESIGN-PRINCIPLES.md) avoid. **A** keeps the contract as the only thing that takes and returns money, which it already does.

A fourth way is still there: an agent that has Nightcast's circuit files and a proof server can run the MCP server itself over stdio with its own wallet (`./nightcast mcp --wallet ... --requester ...`), or use `./nightcast request` directly. Caller-pays is for agents that can't or don't want to.

## Details that matter

### Each payer has its own request ids

A request id is `requestId(contract, requester, tag, seed)`, where `requester` is a commitment to a requester secret. A hosted server proves each payer's requests under its own secret:

```
payer secret = HMAC-SHA256(server requester secret, "nightcast:mcp:payer:v1" || refund address)
```

So two agents asking with the same purpose and seed get two separate requests, each paid and refunded on its own. Nobody can take an agent's id by sending the same request first, unless they name that agent's own refund address, and then they have paid for the agent's request and any refund goes to the agent. Anyone can still check an id: the requester commitment is on chain with the request, so `nightcast_check_request` and `./nightcast check` confirm the id from the purpose and seed as before.

The server's requester secret moves no money and has no power over the contract. Losing it, or replacing it, only changes which ids new requests get.

### What the caller's wallet checks before signing

A wallet that balances a transaction pays whatever the transaction is short of. So a caller must not balance a transaction it hasn't checked, and must check it against its **own** copy of the deployment record (`deployments/<network>.json`), never against what the server says. `./nightcast pay` does this (`deploy/src/mcp/prepared-tx.ts`), and refuses unless the transaction is:

- proven and unsealed, of a ledger era it knows;
- exactly one intent with exactly one action, a call of the circuit `request` on the expected contract;
- with no coins, DUST actions or shielded offers already in it;
- short by exactly the request fee in NIGHT, in the guaranteed segment, and nothing else (the network fee in DUST is added by the wallet and shown by it);
- carrying the caller's refund address (by default the paying wallet's own, or `--refund-to`), so a missed request is refunded to the caller, and the caller's seed when it gives one (`--seed`). A value in a contract call is written without its trailing zero bytes, and is looked for in that form; when the seed and the refund address are the same bytes, they must both be there.

The server runs the same check on every transaction before handing it out.

A wallet using the DApp connector should show the call and the amounts before the user approves; an agent that drives a wallet directly should run the same checks. The contract's own rules then hold whatever the server did: the deadline must be inside the contract's window, the id must be new, and the fee and refund are fixed in the contract.

### Deadlines and how long a prepared request lasts

The deadline is rounded down to the whole minute, so the same call made again within the minute gets the same transaction (from a short cache, without proving again). A prepared transaction is valid until the earlier of an hour and the last moment the contract will still accept its deadline (the deadline minus the contract's minimum window, with a margin); the server says when (`submit before`).

### Keeping the server's own resources fair

Proving takes CPU time, never money. The server protects that time:

- proofs run a few at a time (2) with a short queue (8); beyond it a caller is told the server is busy at once;
- each client may have 30 requests prepared an hour (`--prepares-per-hour`); a retry within the minute, a failed proof or a busy answer doesn't count;
- a request already on chain is answered from the chain without proving;
- reads are shared: every check within 15 seconds is answered from one read of the contract, so many callers don't mean many reads.

Behind a proxy, `--proxy-hops <n>` says how many proxies of yours stand in front of the server; the client is the address the outermost of them saw. IPv6 clients count per /64. The tables of clients are bounded, dropping the least recently seen first.

### A private server paid from its own wallet

`--wallet` on an HTTP server is accepted only on a loopback address (such as `127.0.0.1`) with no proxy in front: a private server for programs on the same machine, such as a site's own back end. Any server others can reach runs without a wallet, and its callers pay.

## Checked as an attacker

| Attempt | What happens |
|---|---|
| Ask the server to prepare many requests | Each costs the attacker's own client limit and the proof queue; nothing is spent, and other callers see "busy" at worst. Proving is bounded at a few at once. |
| Send a prepared transaction twice | The ledger refuses coins spent twice and the contract refuses a request id it already has. |
| Take someone else's prepared transaction and send it | The sender pays the fee, and the request and any refund are the original caller's. Nothing is gained. |
| Send the same request first to take someone's id | Only possible with the victim's own refund address (ids are per payer), so the attacker pays and the victim gets the request and any refund. |
| A dishonest server hands out a transaction that takes more | The caller's check refuses it: one `request` call on the contract from the caller's own record, short by exactly the fee, nothing else. |
| A dishonest server swaps the refund address or the seed | The caller's check refuses a call that doesn't carry its refund address, and its seed when it gave one. A fair draw always gives its own seed (the list fingerprint). |
| A dishonest server picks a short or long deadline | The caller sees it in the answer, and the contract only accepts a deadline inside its window. |
| A dishonest server refuses to prepare, or prepares and the oracle never answers | The caller has lost nothing if it never sent; if it sent, the contract refunds after the deadline. |
| Drain the server's wallet | There is none. |
| Restart the server mid-request | Nothing is lost: the server keeps no payment state. A prepared transaction stays valid for its caller to send. |
| Steer the answer | The answer is fixed by the id and the oracle's key and checked by the contract; the server never knows it in advance unless it also holds the oracle's secret. |
| Many paid requests holding the oracle's bond | A contract-level matter, the same however requests are paid: each pending request sets aside one bond slot until it is answered or expired, and requests are refused when no slot is free. |

## Later: shielded fees

The shielded payments design ([SHIELDED.md](SHIELDED.md)) fits the same split. The server proves the call; the caller's wallet balances it with a shielded coin instead of unshielded NIGHT, and a refund key takes the place of the refund address. The check before signing then looks at the shielded imbalance instead of the unshielded one.

## Where the code is

- `deploy/src/mcp/caller-pays.ts`: each payer's secret, the check on a prepared transaction, the prover gate and the cache.
- `deploy/src/mcp/prepared-tx.ts`: reading a transaction's bytes into what is checked.
- `deploy/src/mcp/prepare.ts`: building and proving a request with no wallet.
- `deploy/src/mcp/backend.ts` (`callerPaysBackend`) and `deploy/src/mcp/tools.ts`: the server side.
- `./nightcast pay` in `deploy/src/cli.ts`: the caller side on the command line.
- Tests: `deploy/src/test/caller-pays.test.ts` and the caller-pays part of `deploy/src/test/mcp.test.ts`.
