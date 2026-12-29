# The hash network: every test on a real network

A running record of what has been tried on Midnight's networks with the hash network
([HASH-NET.md](HASH-NET.md)), what happened, and what it showed. Newest deployment first; within a
deployment, in the order things were done. Times are UTC. Every transaction can be looked up on
Preprod by its id.

Checks that run without a network are listed [at the end](#checks-without-a-network).

**How entries are added:** after each run on the VM (`network/threshold/vm/hnet.sh`), its lines from
`/root/nightcast-secrets/hash-net/run.log` are written up here: what was run, each call's proof time
and transaction, the result, and anything that went wrong. Failures stay in.

---

## Deployment 1 (Preprod, 29 December 2026): the measuring run

Every operator's key is on one machine (the house and test operators `op-1`, `op-2`), driven by
`network/threshold/ops/hash-ops.mjs`. Its purpose: prove each of the contract's calls with a real
proof, time it, and check every value. It is not the network other operators will join.

| | |
|---|---|
| Contract | `508a8dfa4b766312dbd8b63344676146bac0be9e2641ed9709f7f21c17717e0c` |
| Network | Midnight Preprod (ledger 9), through our own node and indexer |
| Source | branch `hash-net` (pull request #158), compiled with Compact 0.36.1 |
| Circuits | 20, each with the compiled verifier key; locked (nobody can change its code) |
| Times | a sender's "now" within 120 s; dealing 600 s; each later setup step 900 s; answering 600 s; epoch 7200 s |
| Money | bond 1 tNIGHT a slot, at least 10 slots; 2 slots for taking no part in a setup; 1 slot for a void request; fee 0.5 tNIGHT; 3 missed requests allowed; 4 requests open at once |
| Paid from | `mn_addr_preprod1y8d2dtntzg928szx0kwdyf8l2npszgcuekn00h4erlecp4ka6apq82yemr` (5,000 tNIGHT from the faucet) |
| Machine | 8 cores; its own proof server (6 cores, 8 GB limit) |

In the tables, "proof" is the call's own proof and "in all" is from starting the call to seeing it on
chain (the fee's proof and the wait for a block add about 35 s). "Priced / allowed" are two different
measures, in ms, shown side by side: the whole time the ledger charges the transaction for, and the
time ledger 9 allows for *dismissing* it (2 microseconds a byte), which covers checking its proofs
and the part of the call that runs before the fee is taken, not the rest. So "priced" may be the
larger. The ledger's own check of the time to dismiss, as the node makes it, **passed for every call
below**.

### 1.0 Deploy and lock (00:04 to 00:06) — passed, first attempt

| Step | Time | Transaction |
|---|---|---|
| Deploy with 4 of the 20 circuits (0.512 of a block) and a single-use maintenance key | 30 s | `00b588cae0f16c889830fa392b2f13de99dcd57c5421eff291ad1c67402622f8b1` |
| Add 13 circuits' keys: standDown, topUp, valueFor, answer, answerAlone, claim, complain, deal, finalise, leave, register, request, requestFor | 37 s | `0019ca6c8602a008320ad37b3225ddfc75bca8c836b6387654d2058c4e1bb57919` |
| Add 3 circuits' keys: revealPart, seal, withdraw | 30 s | `00998dedb6f4fe41373fb4749485498b41f61f801e293dcd3270885d6696054c71` |
| Lock: the authority replaced by an empty committee | 36 s | `00091fbd5c301ebdcbee19173fbdc4b15a8a4d1ce1f208ad766fb9c7251eddabc3` |

Read back from the chain, all ok: locked; exactly its 20 circuits; the times, the bond and the request
settings above; the house is the operator id given; no epoch, operators or requests yet.

### 1.1 The house alone: epoch 1 and request 0 (00:14 to 00:42) — passed

`hnet.sh alone`: the house registers, opens a committee of one, deals, seals, begins, takes a request,
answers it in one call, and after the deadline the request is settled and the house collects.

| Call | Proof | In all | Priced / allowed | Transaction |
|---|---|---|---|---|
| register (house, 12 slots) | 16.4 s | 54 s | 26.4 / 33.0 | `0064cbdc9327a94024a00428646fda46381265a33feef0029f13b31feb1d18c42e` |
| openEpoch | 3.8 s | 58 s | **30.13 / 30.2** | `006e7edcd5afacf436b6235da4331fb81410f97c3da131b7129b5511b19bbc00cf` |
| deal (seat 1) | **71.1 s** | 106 s | 23.0 / 31.6 | `0027ede04101e3c5c79643ce0df18bc0d2f0fd72edde3d1c101051b2fb233fa220` |
| seal (subkey 0) | 33.3 s | 68 s | 21.8 / 31.8 | `006a27c767adb8870b3aa51b52e06cdc19e89173b25acc21aa0f471dcb81519691` |
| begin | 2.9 s | 37 s | 22.9 / 28.4 | `003300cd056c811c8f2486077465ad6a3beacc1d35da334c826fc0987730babe0f` |
| request "alone" | 20.9 s | 51 s | 28.9 / 33.4 | `005114b78c8bfd94f764ec247d11ca35759420f5e996ca495cadaab3b2b68b3881` |
| answerAlone | **13.1 s** | 49 s | 20.5 / 32.2 | `002668e49fe069f8ef4e2a698330ac203fed13d10274fd94181eddead9ca7ad028` |
| settle, claim | | | | not copied from the log (the chain shows the request paid and nothing left to claim) |

- Epoch 1: 1 of 1, one subkey, serving since 00:20:41.
- **Request 0** `be6ef4b0bda54bb1d7110a338ba0474106f49775c836ea29b2d049e058245ce1`: on chain 00:21:12, value on chain 00:22:02: **about 50 s from request to value.**
- **Value** `de5dfc120ec89de5152690eb37c23f83fabeab480f5ebdf63507681301f19983`: the same as the one worked out off chain from the subkey.
- Fees: about 0.46 DUST a call with three DUST coins; the request 2.22 DUST. Proof server memory: up to 1.8 GiB.
- **Went wrong:** the run's closing status failed (`l.open.read is not a function`: a script bug, after every call had worked). Fixed in `df3eea4`.

### 1.2 Two operators join (01:03 to 01:04) — passed, at the second try

`hnet.sh join 2`.

| Call | Proof | In all | Priced / allowed | Transaction |
|---|---|---|---|---|
| register (op-1, 12 slots) | 12.1 s | 50 s | 36.6 / 51.5 | `00b20696bbc899150d1a90a2a2c7fff14ba5ca4f8ee4d659ce0587b3328306e44e` |
| register (op-2, 12 slots) | 4.7 s | 52 s | 37.2 / 51.6 | `009796df2534caf67f6c3e430bb6e41dcbddad8ffe12104ca67f30982edc4c112d` |

- Anyone registers: nobody invited them. They have places 1 and 2 in the turns and count from the next committee.
- From here each fee is paid with six DUST coins (see finding 1).
- **Went wrong first (the script, not the contract), at 00:50, and again at 01:29 when starting 1.3:** before its calls, the script tried to split the wallet's NIGHT into eight UTXOs so as to pay with eight DUST coins. With equal UTXOs a split spends as many as it makes: it never reached eight, gave up after 10 minutes, and each try burnt about 200 DUST. The wallet keeps six UTXOs; the scripts now pay with six coins and never split (`848332c`).

### 1.3 Epoch 2: the first 2 of 3 (03:38 to 04:24) — passed

`hnet.sh epoch`. Seats in order: op-1, op-2, house (the house has the last seat). Three subkeys, each held by two seats.

| Call | Proof | In all | Priced / allowed | Transaction |
|---|---|---|---|---|
| openEpoch (3 seats) | 3.0 s | 34 s | **53.2 / 50.0** | `0061c8aa083c91bd0313a75b1e2d9b7088fcd11c84a744163e534cc352a1785450` |
| deal (op-1, seat 1) | 51.7 s | 89 s | 31.9 / 49.7 | `00d20e459ec4ca7b85a8bc3dc4c90a5474d1dc6fefef0480b09c40d1ef37238b3b` |
| deal (op-2, seat 2) | 52.4 s | 100 s | 32.2 / 49.7 | `00ee54fcf69889a8b0144d5a6a30789af6eee96642f8cd18aebfb63ae5e8588196` |
| deal (house, seat 3) | 45.1 s | 83 s | 32.2 / 49.7 | `00a0b32783437ed7ed03c68239ba7d173ae7b08b43eeae3ceff6412b42ebe44cb0` |
| seal × 3, begin | | | | not copied from the log (the chain shows 3 subkeys sealed and the committee serving) |

- Opened 03:38:24; dealing done by 03:43; nobody complained; settled at 04:18:52; sealed and **serving since 04:24:07.**
- **Went wrong first, twice:** about 01:25 `openEpoch` was asked for before epoch 1's two hours were over, and the contract refused it ("the serving committee's epoch isn't over"); nothing was sent, and the script now waits (`95af067`). At 01:29 the run stopped at the NIGHT split described under 1.2, before it reached the contract.

### 1.4 Request 1: all three seats answer (05:05 to 05:18) — passed

`hnet.sh ask`.

| Call | Proof | In all | Priced / allowed | Transaction |
|---|---|---|---|---|
| request "test" | 15.6 s | 64 s | 37.0 / 51.4 | `0045d3e7bf7b51eba075bb66c7b5cc006cad8bff9aa0d6c98a681154e2f796dfde` |
| answer (op-1, seat 1, subkeys 1 and 2) | 54.6 s | 102 s | 37.6 / 50.7 | `008058a679a8cfc7cf87f19198f7d39b5b12c525d6782b522b86829fe9077c98a9` |
| answer (op-2, seat 2, subkeys 0 and 2) | 52.1 s | 102 s | 37.9 / 50.7 | `00a694a3b3ecbf630e05b7a687d74cad7adcb48a5f6aa46a08087413afd039a33e` |
| answer (house, seat 3, subkeys 0 and 1) | 37.1 s | 77 s | 37.9 / 50.7 | `0081d1bf42086e30f9396dc0b54813f2d95e07fec674bda8891602c0253ae5c6a0` |
| finalise | 14.1 s | 64 s | 30.6 / 49.9 | `00f99a9c8fbfef25522b2d1b7b0f0479c6636af9e433221fa4e031643daa3dd56e` |
| settle | | | | not copied from the log (the chain shows it paid) |

- **Request 1** `f69e91deffdb01f78de4ffb07c6860ed22452ab53a32d3fd1c3fd6a3a8c5d8e2`.
- **Value** `8cc836dc3522a704808776a01793d97f332face0589880269d60a5e76f0b7a26`: **the first value from a committee**, and the same as the one worked out off chain from all three subkeys.
- Paid: the fee shared by the three seats (0.166666 tNIGHT each).
- Proof server memory: up to 3.6 GiB.
- From one machine the answers ran one after another: about 6 minutes from request to value. With each seat on its own machine it would be about 100 s for the answers and about 64 s for `finalise`: **roughly 3 minutes.**

### 1.5 Request 2: only two of the three answer (05:30 to 05:42) — passed

`hnet.sh do spends:6 request:two answer:op-1 answer:house finalise settle`. op-2 stays silent. **This is the threshold itself.**

| Call | Proof | In all | Priced / allowed | Transaction |
|---|---|---|---|---|
| request "two" | 10.0 s | 51 s | 37.1 / 51.4 | `00b2d1b7c390e67bb34433c561a86ccceea91556d0751216fc995b3f9c8e975223` |
| answer (op-1, seat 1) | 56.5 s | 103 s | 38.0 / 50.7 | `00e52abeba28e11a3a6ce5b1ffe966677b7f6ec5a9b01c16e03a7989c78c494808` |
| answer (house, seat 3) | 36.9 s | 149 s | 38.0 / 50.7 | `0047930e6cfb5d7042f14d57e8f7827eb075f19defc391c352ba43fd14eef6b149` |
| finalise | 13.9 s | 70 s | 30.6 / 49.9 | `00a7240f9d1759ff53c5e5480974726741ed2ea23c86a6e901582e366fd176de5b` |
| settle | 2.2 s | 37 s | 40.2 / 48.6 | `000e97af9afb242d7ebeda95b0123dcfb4da2932b016c1105913d3770bab8d5e80` |

- **Request 2** `1412c6f607d135df5b51722a83d2b222b3bf287e8331027a14e14830f67f3964`.
- **Value** `3117aa0560638f531f87c66277dbcc67db2ad6741ae9e86455d61adbddd43792`, from seats 1 and 3 alone: the same as the one worked out off chain from all three subkeys.
- Paid: the fee shared by the two seats that answered. op-2 "missed 1 in epoch 2"; no bond was taken, because the request was answered.
- Afterwards: bonds 12 / 12 / 12 slots; earned and not yet claimed: house 0.416666, op-1 0.416666, op-2 0.166666 tNIGHT.

### 1.6 Request 3: only one of the three answers (09:35 to 09:48) — passed

`hnet.sh do spends:6 request:one answer:house settle claim:house claim:op-1 claim:op-2`. Two are needed, so the request must come out void.

| Call | Proof | In all | Priced / allowed | Transaction |
|---|---|---|---|---|
| request "one" | 10.9 s | 41 s | 37.1 / 51.4 | `008dd772909c14804a046585a754db296563cdc69e2a675b7bd81b3921bebea3b4` |
| answer (house, seat 3) | 41.2 s | 82 s | 38.0 / 50.8 | `0084e5e9e1dc3819c37a5e90e48724c093b9f33daea3880b246593973492854559` |
| settle | 1.9 s | 50 s | 45.5 / 49.8 | `00d6a307aca255c723074c052d5f5c525023c54b292a66ecdd2fb22ffda7fcd74a` |
| claim (house, 0.416666 tNIGHT) | 6.7 s | 41 s | 29.5 / 50.0 | `0081eeacadc9ed68d46d23233046e0ef8951f2d9ecb1cc73ef246cf2265ca8cdd8` |
| claim (op-1), claim (op-2) | | | | to be added from the log |

- **Request 3** `ae9b3972bd5aa337ab033cebb61e3aaa31f6ae45163ad940871ead63b0aed30c`: no value (one answer is not enough to make one, which is the point).
- **Void:** "1 of 3 answered in time and 2 are needed; its fee went back."
- **Fines:** op-1's bond 12 -> 11 slots (missed 1 in epoch 2); op-2's 12 -> 11 (missed 2 in epoch 2); the house's untouched.
- `settle` did 177 ledger steps here (20.6 ms), against 129 when it paid two seats.

### 1.7 Two more join, and epoch 3: the first 3 of 5 (09:53 to 10:52) — passed

`hnet.sh join 4` (op-3 and op-4 register, 12 slots each; places 3 and 4), then `hnet.sh epoch`. Seats in
order: op-3, op-4, op-1, op-2, house: the turns went on from where epoch 2 left them, and the house has
the last seat. Ten subkeys, each held by three seats.

| Call | Proof | In all | Priced / allowed | Transaction |
|---|---|---|---|---|
| openEpoch (5 seats) | 6.3 s | 44 s | 70.2 / 51.9 | `00d141e0d76f94e2c8ac3a94065535691010e6c534bf12f4860b3258b3bda6c71f` |
| deal (op-3, seat 1) | 59.8 s | 104 s | 32.4 / 50.3 | `0034ef26235b718cb4e55628631f37932ceb471ccdb2d360dcfd09d1692fea8aef` |
| deal (op-4, seat 2) | 47.8 s | 95 s | 32.9 / 50.3 | `00ff5baaad6aca884fa0930c1e9de855be7610173e1a2e7c7deb792885892bc2f1` |
| deal (op-1, seat 3) | 44.0 s | 88 s | 33.6 / 50.3 | `00bb1cfa746dcf96221d54b9189b89d0a70c412ce9a13fe0fe200621a1bc2d6b19` |
| deal (op-2, seat 4) | 50.2 s | 101 s | 33.8 / 50.3 | `008e95f3baaa62627e7d88c789020d78e32be82e98f16682433995e02b55d4ea1e` |
| deal (house, seat 5) | 42.5 s | 84 s | 33.9 / 50.3 | `0062cc876cdb2eb0691285b360c251779f5b99c2df09f78133aa7970b9ec6d4d02` |
| register × 2, seal × 10, begin | | | | not copied from the log (the chain shows 10 subkeys sealed and the committee serving) |

- Opened 09:59:43, dealing until 10:10:00: all five seats dealt from one machine by 10:07:44. Settled 10:40:00; ten subkeys sealed in about 12 minutes; **serving since 10:52:38.**
- **`openEpoch` with five seats: 336 ledger steps (46.9 ms), and the ledger's own check passed.** This confirms finding 1 as corrected: opening a committee of five is not too heavy.
- op-1 and op-2 sat again with bonds of 11 slots and one and two misses behind them: within what is allowed.
- Proof server memory: up to 3.8 GiB.

### 1.8 Request 4: the committee of five (about 11:38 to 11:50) — passed

`hnet.sh ask`. All five seats answered, one after another from one machine, and all inside the 10 minutes.

| Call | Proof | In all | Priced / allowed | Transaction |
|---|---|---|---|---|
| request "test", answer × 5 | | | | not copied from the log |
| finalise (10 outputs) | 21.2 s | 69 s | 42.0 / 51.4 | `00d75e35427223610b39c4f2194079de0b8479501aa1ffbba396df96675ff0b78f` |
| settle | 3.6 s | 55 s | 46.9 / 49.3 | `00a76cc6869c177e302ff8520ccdba8f4b79ab6820864cc7170d94b4a36e47ad42` |

- **Request 4** `a3f418afd316…`, to be answered by 11:48:50.
- **Value** `31d915ffc154c1d92831e6ff8194c8ec316487529b14611390339671c00dd8db`: the same as the one worked out off chain from all ten subkeys.
- Paid: the fee shared by the five seats, 0.1 tNIGHT each. No misses, no bond taken.
- `finalise` with ten outputs: 108 ledger steps (19.8 ms), against 46 (8.4 ms) with three.

### Not yet tried on this deployment

- A complaint and a revealed part (`complain`, `revealPart`); a seat that takes no part in a setup; a setup that fails (`fail`).
- `leave`, `standDown`, `topUp`, `withdraw`; a request from another contract (`requestFor`, `valueFor`).
- Three of the five answering alone; a committee of 4; and the house retiring and coming back as an ordinary operator (it takes a fifth operator besides the house).

### Findings

1. **`openEpoch` grows with the seats, and that has not been a problem.** The house alone: 115 ledger steps (14.8 ms). Three seats: 222 steps (29.9 ms), about 53 steps a seat. *Corrected 29 Dec:* this was first written up as "too heavy: priced 53.2 ms against 50.0 allowed". Those are different measures (see the note above the tables): all of `openEpoch`'s steps run after the fee is taken, so they don't count towards the time to dismiss, and the ledger's own check passed. What limits it is a block's budget, which a call of this size is far inside. **Confirmed with a committee of five (1.7): 336 steps, passed.**
2. **Each extra DUST spend** adds about 3,080 bytes to a transaction (6.2 ms more allowed) and about 2.65 ms of cost, so it widens the margin by about 3.5 ms.
3. **Speed.** The house alone: about 50 s from request to value. A committee, each seat on its own machine: roughly 3 minutes, of which about a minute is `finalise` as a separate transaction. To shorten: let the answer that completes the set finalise in the same call.
4. **Proof times** on 6 cores: `deal` 45 to 71 s, `answer` 37 to 57 s, `seal` 33 s, `request` 10 to 21 s, `register` 5 to 16 s, `answerAlone` 13 s, `finalise` 14 s, `openEpoch`, `begin` and `settle` 2 to 4 s.
5. **Dealing from one machine** took 5 minutes for three seats. Five would not fit this deployment's 10 minutes from one machine (operators on their own machines deal at the same time).
6. **Splitting NIGHT burns DUST** (about 200 a try here): a wallet's coins should be made once, before it is used.

---

## Checks without a network

Run by `network/threshold/check/run-hash-net.sh` and on every push (`.github/workflows/hash-net.yml`),
against the contract as compiled:

| Check | What it covers | Result |
|---|---|---|
| `check/hash-net-check.mjs` | The contract's whole life in memory: the house alone, then 2 of 3, 3 of 4 and 3 of 5; every set of t seats gives the same value and no t - 1 can finish one; bad parts, silent seats, failed setups, refunds, fines, the money; the house retiring, coming back as an ordinary operator, twelve operators taking turns, and the network coming back after most leave | 77 checks pass |
| `ops/hash-lib.check.mjs` | The scripts' own functions (parts, subkeys, private states) against the contract: the house alone, 2 of 3, 3 of 4, and 3 of 5 with a seat silent in the setup | 16 checks pass |
| `ops/hash-deploy.mjs offline` | The deployment built without a network: the constructor's own checks, each transaction priced against the block limits, circuits and settings | passed on the VM, 29 Dec 2026 |
