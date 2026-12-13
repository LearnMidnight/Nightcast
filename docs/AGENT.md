# AI agents and the threshold network: each pays its own fee

An AI agent can ask the Nightcast threshold network for random values through an MCP server that pays every fee from the **agent's own wallet**. Each agent runs its own copy with its own wallet. There is no shared wallet to drain, and nobody else's fee is ever paid. This follows caller-pays ([CALLER-PAYS.md](CALLER-PAYS.md)) for the threshold network. The hosted, wallet-less version that CALLER-PAYS.md describes for v1 can come next.

Code: `network/threshold/ops/agent.mjs` (the server) and `agent-core.mjs` (the tools and the protocol), checked by `agent.check.mjs`.

## The tools

| Tool | What it does |
|---|---|
| `threshold_status` | Which committee is serving (any *t* of *n* answers make a value), the fee, open requests. Reads only. |
| `threshold_wallet` | The agent's own wallet: its address and what it holds. |
| `threshold_request` | Asks for a value, paying the fee from the agent's wallet. The tag says what it's for: text, or 64 hex characters (a list fingerprint, or a private draw's `privateTag`, see [PRIVATE-DRAWS.md](PRIVATE-DRAWS.md)). With `wait: true` it waits and returns the value. |
| `threshold_value` | Where any request stands: waiting (answers in so far), answered (the value), or void. Reads only. |

Every value is the threshold network's, checked by the contract like any other. The server only sends the agent's own request and reads the chain.

## On the VM (Preview)

```
bash /root/Nightcast-preview/network/threshold/vm/pnet.sh agent-new my-agent 50   # its own wallet, 50 tNIGHT from the Preview wallet
bash /root/Nightcast-preview/network/threshold/vm/pnet.sh agent my-agent          # the MCP server (stdio): what an MCP client runs
```

The first start reads the chain for the new wallet, which takes about 15 minutes. Until then the tools say so. An MCP client's configuration, for example:

```json
{
  "mcpServers": {
    "nightcast-threshold": { "command": "bash", "args": ["/root/Nightcast-preview/network/threshold/vm/pnet.sh", "agent", "my-agent"] }
  }
}
```

It reads Preview from our own node and indexer when `pnet.sh own-node on` is set ([OWN-NODE.md](OWN-NODE.md)).

## Elsewhere

`node network/threshold/ops/agent.mjs --network preview --wallet <file>` from a Nightcast checkout with the threshold contract built (`bash network/threshold/check/run-net.sh`). It needs a proof server (`--proof-server-port`) and the deployment record (`NIGHTCAST_TNET_RECORD`).

## Fair and private draws

- **Fair:** fix what is being drawn first, and use its fingerprint as the tag, so the value is bound to it before it exists. Then pick with the SDK (`pick`, `pickMany`).
- **Private:** use `privateTag(listFingerprint, salt)` as the tag, then `privateRandomness(value, salt)`. Only those given the salt can read the result.
