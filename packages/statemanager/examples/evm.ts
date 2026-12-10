import { createEVM } from '@ethereumjs/evm'
import { RPCBlockChain, RPCStateManager } from '@ethereumjs/statemanager'

import type { EVMMockBlockchainInterface } from '@ethereumjs/evm'

const main = async () => {
  try {
    const provider = 'https://path.to.my.provider.com'
    const blockchain = new RPCBlockChain(provider)
    const blockTag = 1n
    const state = new RPCStateManager({ provider, blockTag })
    // RPCBlockChain is read-only (no `putBlock`); the EVM only reads blocks for BLOCKHASH.
    const evm = await createEVM({
      blockchain: blockchain as unknown as EVMMockBlockchainInterface,
      stateManager: state,
    })
    console.log(`EVM ready with RPC state at block ${blockTag}`)
  } catch (e) {
    console.log((e as Error).message) // fetch would fail because provider url is not real. please replace provider with a valid RPC url string.
  }
}
void main()
