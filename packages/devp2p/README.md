# @ethereumjs/devp2p `v10`

[![NPM Package][devp2p-npm-badge]][devp2p-npm-link]
[![GitHub Issues][devp2p-issues-badge]][devp2p-issues-link]
[![Actions Status][devp2p-actions-badge]][devp2p-actions-link]
[![Code Coverage][devp2p-coverage-badge]][devp2p-coverage-link]
[![Discord][discord-badge]][discord-link]

Ethereum **devp2p** networking stack in pure TypeScript — node discovery (**DPT** v4 UDP + **EIP-1459** DNS ENR trees), **RLPx** encrypted transport (ECIES + Snappy), **ETH** (`eth62`–`eth72`), **SNAP** (`snap/1`), and **ETHY** (`ethy/0`) subprotocols, plus a threaded worker host and an interactive lab CLI/TUI.

- **Full wire stack** — Kademlia `DPT`, DNS `ENR` trees, `RLPx` sessions, `ETH` (62–72), `SNAP`, and `ETHY/0` custody protocol
- **Off-main-thread networking** — `createThreadedNetwork()` runs `DPT` + `RLPx` on a `worker_threads` worker with transferable buffers and Good Citizen replies
- **Interactive CLI & two-pane TUI** — spin up local daemons, dial peers, inspect live messages, and run declarative JSON wire scenarios
- **NAT & reachability helpers** — optional UPnP IGD / NAT-PMP (`NatManager`) and `ExternalEndpointTracker`
- **Pure JS default** — audited `@noble/*` crypto, Node.js ≥ 22

Runnable examples live in [`examples/`](./examples/). Generated API: [`docs/`](./docs/README.md).

## Installation

```shell
npm install @ethereumjs/devp2p @ethereumjs/common
```

Requires `@ethereumjs/common` on the same major version for chain config, bootnodes, and fork IDs. Run the bundled CLI with `npx devp2p --help`.

## Choose a path

| Goal | Start here |
| --- | --- |
| Inspect discovery, handshakes, and ETH/SNAP frames interactively | [CLI & two-pane TUI](#cli--two-pane-tui) (`npx devp2p tui`) |
| Keep P2P I/O off the main thread in a client or tool | [Threaded network](#threaded-network) (`createThreadedNetwork()`) |
| Embed `DPT` / `RLPx` / `ETH` / `SNAP` / `ETHY` directly | [Library stack](#library-stack) + [`examples/`](./examples/) |
| Talk to live mainnet bootnodes or public peers | [`examples/manual/`](./examples/manual/) (`npm run accept:live -- eth68`) |
| Assert wire behavior in deterministic tests | [JSON scenarios](#json-scenarios) (`npm run test:scenarios`) |

## Library stack

High-level architecture ([diagram](./diagram/devp2p.svg)):

```text
  Your app                    @ethereumjs/common (chain, bootnodes, forkId)
      │                                    │
      ▼                                    ▼
    DPT ──peer table──► RLPx ──capabilities──► ETH / SNAP / ETHY (per Peer)
   UDP v4              TCP + ECIES              RLP + optional Snappy
   optional DNS ENR
```

| Layer | Exports | Role |
| --- | --- | --- |
| Discovery | `DPT`, `DNS`, `ENR`, `buildEip1459Tree` | Kademlia UDP v4 peer table, ban list, EIP-1459 DNS ENR trees |
| Transport | `RLPx`, `Peer`, `NatManager`, `ExternalEndpointTracker` | ECIES handshake, capability negotiation, ping/pong, optional UPnP/NAT-PMP |
| Subprotocols | `ETH`, `SNAP`, `ETHY` (`*MessageCodes`) | Wire messaging (`eth62`–`eth72`, `snap/1`, `ethy/0`) |
| Keys & utils | `genPrivateKey`, `pk2id`, `id2pk`, `devp2pDebug` | secp256k1 node keys and debug namespace |

`DPT`, `RLPx`, and each negotiated subprotocol expose an `events` emitter (`EventEmitter3`). Register listeners before bootstrapping or dialing:

```ts
import { EthMessageCodes } from '@ethereumjs/devp2p'
import { hexToBytes, intToBytes } from '@ethereumjs/util'

import type { ETH } from '@ethereumjs/devp2p'

rlpx.events.on('peer:added', (peer) => {
  const eth = peer.getProtocols()[0] as ETH

  eth.sendStatus({
    td: intToBytes(17179869184),
    bestHash: hexToBytes('0xd4e56740f876aef8c010b86a40d5f56745a118d0906a34e69aec8c0db1cb8fa3'),
    genesisHash: hexToBytes('0xd4e56740f876aef8c010b86a40d5f56745a118d0906a34e69aec8c0db1cb8fa3'),
  })

  eth.events.once('status', () => {
    eth.sendMessage(EthMessageCodes.GET_BLOCK_HEADERS, [
      Uint8Array.from([1]),
      [intToBytes(1), Uint8Array.from([1]), Uint8Array.from([]), Uint8Array.from([])],
    ])
  })

  eth.events.on('message', (code, payload) => {
    /* BLOCK_HEADERS, NEW_BLOCK_HASHES, … */
  })
})
```

Minimal CI examples: [`examples/dpt.ts`](./examples/dpt.ts), [`examples/rlpx.ts`](./examples/rlpx.ts). Live mainnet examples: [`examples/manual/dptDiscovery.ts`](./examples/manual/dptDiscovery.ts), [`examples/manual/peerCommunication.ts`](./examples/manual/peerCommunication.ts).

### Events summary

| Emitter | Events |
| --- | --- |
| `dpt.events` | `peer:added`, `peer:removed`, `peer:new`, `listening`, `close`, `error` |
| `rlpx.events` | `peer:added`, `peer:removed`, `peer:error`, `listening`, `close`, `error` |
| `eth.events` | `status`, `message` |
| `peer.events` | `error`, `ping`, `pong` |

## Threaded network

`createThreadedNetwork()` / `Devp2pWorkerClient` runs `DPT` + `RLPx` on a dedicated `worker_threads` Worker, keeping UI, RPC, or EVM execution responsive. Large frames use transferable `ArrayBuffer`s. Discovery throttling and empty **Good Citizen** replies for `GET_*` requests are enabled by default (pass `goodCitizen: false` to forward every inbound frame to the main thread).

```ts
import {
  createThreadedNetwork,
  genPrivateKey,
  resolveThreadedNetworkModuleUrl,
} from '@ethereumjs/devp2p'

const workerModuleUrl = resolveThreadedNetworkModuleUrl(import.meta.url)

const client = await createThreadedNetwork(
  {
    privateKey: genPrivateKey(),
    chain: 'mainnet',
    capabilities: ['eth68', 'snap1'],
    listenPort: 30303,
    status: {
      td: '0x040000000000',
      bestHash: '0xd4e56740f876aef8c010b86a40d5f56745a118d0906a34e69aec8c0db1cb8fa3',
      genesisHash: '0xd4e56740f876aef8c010b86a40d5f56745a118d0906a34e69aec8c0db1cb8fa3',
    },
  },
  workerModuleUrl,
)

client.events.on('telemetry', (snap) => {
  /* peer ids, caps, RTT, worker diagnostics */
})
client.events.on('protocol', ({ protocol, peerId, code, payload }) => {
  /* handle ETH/SNAP/ETHY frames not answered in the worker */
})

client.connectPeer({ id: remoteId, address: '127.0.0.1', udpPort: 30304, tcpPort: 30304 })
client.stop()
```

Run `npm run threaded:smoke` inside `packages/devp2p` for a localhost worker + Good Citizen smoke check (no external sockets). Use `inProcess: true` in unit tests.

## CLI & two-pane TUI

The `devp2p` CLI manages long-lived node daemons (`node run`) backed by a local `./lab` directory (`--dir` to override) and short one-shot control commands over Unix sockets.

### Two-pane TUI (fastest start)

![Alice and Bob in the two-pane TUI after STATUS, peer list, and an empty header answer](./diagram/tui-two-pane.jpg)

```bash
npx devp2p init --nodes alice,bob   # once (Alice 30300, Bob 30302)
npx devp2p tui                      # spawns both daemons, dials, exchanges STATUS
```

Use **Tab** to switch panes, **Up/Down** for per-pane history, **Enter** to send verbs (`peer list`, `eth send GET_BLOCK_HEADERS …`), and **`q`** / Ctrl+C to quit. Other modes:

```bash
npx devp2p tui --left alice --right bob
npx devp2p tui --left alice --remote 65.108.70.101:30303
npx devp2p tui --pings
```

### Scripted daemon & session verbs

| Area | Commands |
| --- | --- |
| Lifecycle | `init --nodes alice,bob`, `use <name>`, `node run [--events ndjson]`, `node stop`, `attach` |
| Peers & discovery | `peer add <ip> <udp> --tcp <tcp> --wait`, `peer list`, `peer disconnect`, `dpt ping`, `dpt neighbours` |
| Wire & waits | `rlpx ping`, `eth send` / `eth wait`, `snap send` / `snap wait`, `wait --event <name>` |

Commands emit single-line JSON (pipe through `jq .`). Example querying a public Mainnet bootnode from a running `alice` daemon:

```bash
npx devp2p use alice
npx devp2p dpt neighbours 65.108.70.101 30303 | jq .
```

## JSON scenarios

[`scenarios/`](./scenarios/) holds declarative DPT, RLPx, ETH, and SNAP wire specs executed in-process by `ScenarioRunner`:

```shell
npm run test:scenarios
npx devp2p scenario list
npx devp2p scenario run scenarios/eth-status-success.json
```

## Debugging & gotchas

- **Include `ethjs` in `DEBUG`:** `DEBUG=ethjs,devp2p:dpt:*,devp2p:rlpx:peer,devp2p:eth` (omitting `ethjs` silences all loggers). Filter a single peer with `devp2p:FIRST_PEER` or an IP (`devp2p:65.108.70.101`); add `verbose` for payload dumps.
- **Node.js only:** relies on raw UDP/TCP sockets (`node:dgram`, `node:net`) and `worker_threads`; not browser-compatible.
- **ETH handshake timeout:** peers drop connections ~10 s after RLPx connect if `eth.sendStatus()` is not exchanged promptly.
- **DNS integration tests:** opt-in via `DEVP2P_DNS_INTEGRATION=1`.

## API & references

- Generated TypeDoc: [Documentation](./docs/README.md) · Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`)
- Specs: [devp2p RLPx](https://github.com/ethereum/devp2p/blob/master/rlpx.md) · [ETH wire](https://github.com/ethereum/devp2p/blob/master/caps/eth.md) · [SNAP](https://github.com/ethereum/devp2p/blob/master/caps/snap.md) · [EIP-1459 DNS](https://eips.ethereum.org/EIPS/eip-1459) · [ETHY/0 Spec](https://github.com/ethereumjs/protocols/blob/main/devp2p/ETHY-0-SPEC.md)
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MIT](https://opensource.org/licenses/MIT)

[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[devp2p-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/devp2p.svg
[devp2p-npm-link]: https://www.npmjs.com/package/@ethereumjs/devp2p
[devp2p-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20devp2p?label=issues
[devp2p-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+devp2p"
[devp2p-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[devp2p-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[devp2p-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=devp2p
[devp2p-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/devp2p
