import {
  extractBytecodeSelectors,
  hasEip1967ProxySlots,
  parseEip1167Proxy,
  parseEip7702Delegation,
  walkBytecode,
} from '@ethereumjs/evm'

import { SELECTOR, lookupFunctionSelector } from './signatureCatalog.ts'

export type ProxyKind = 'EIP-1167' | 'EIP-1967' | 'EIP-1967-Beacon' | 'EIP-7702' | undefined

export type BytecodeFingerprint = {
  implementedSelectors: string[]
  bytecodeSize: number
  truncated: boolean
  proxyKind: ProxyKind
  proxyTarget?: string
  hasDelegateCall: boolean
  pushes1967ImplSlot: boolean
  pushes1967BeaconSlot: boolean
  opcodeCounts: {
    sstore: number
    sload: number
    call: number
    staticcall: number
    delegatecall: number
    log1: number
    log2: number
    log3: number
    log4: number
  }
  interfaceFlags: {
    erc20: boolean
    erc721: boolean
    erc1155: boolean
    dexPool: boolean
    dexRouter: boolean
    aa: boolean
    weth: boolean
  }
}

const MAX_SCAN_BYTES = 48 * 1024

function hasSelector(selectors: string[], hex: string): boolean {
  const key = hex.toLowerCase()
  return selectors.some((s) => s.toLowerCase() === key)
}

function classifyInterfaces(selectors: string[]): BytecodeFingerprint['interfaceFlags'] {
  const erc20 =
    hasSelector(selectors, SELECTOR.transfer) &&
    hasSelector(selectors, SELECTOR.balanceOf) &&
    (hasSelector(selectors, SELECTOR.approve) || hasSelector(selectors, SELECTOR.transferFrom))
  const erc721 = hasSelector(selectors, SELECTOR.ownerOf)
  const erc1155 = hasSelector(selectors, SELECTOR.balanceOfBatch)
  const dexPool =
    (hasSelector(selectors, SELECTOR.swapV2) || hasSelector(selectors, SELECTOR.swapV3)) &&
    (hasSelector(selectors, SELECTOR.getReserves) ||
      hasSelector(selectors, SELECTOR.slot0) ||
      hasSelector(selectors, SELECTOR.liquidity))
  const dexRouter =
    hasSelector(selectors, SELECTOR.execute) ||
    hasSelector(selectors, SELECTOR.swapExactTokensForTokens) ||
    hasSelector(selectors, SELECTOR.exactInputSingle)
  const aa =
    hasSelector(selectors, SELECTOR.handleOps) || hasSelector(selectors, SELECTOR.validateUserOp)
  const weth =
    hasSelector(selectors, SELECTOR.deposit) && hasSelector(selectors, SELECTOR.withdraw) && erc20
  return { erc20, erc721, erc1155, dexPool, dexRouter, aa, weth }
}

export function fingerprintBytecode(code: Uint8Array): BytecodeFingerprint {
  const truncated = code.length > MAX_SCAN_BYTES
  const scan = truncated ? code.subarray(0, MAX_SCAN_BYTES) : code
  const implementedSelectors = extractBytecodeSelectors(scan)
  const counts = {
    sstore: 0,
    sload: 0,
    call: 0,
    staticcall: 0,
    delegatecall: 0,
    log1: 0,
    log2: 0,
    log3: 0,
    log4: 0,
  }
  let hasDelegateCall = false
  const proxySlots = hasEip1967ProxySlots(scan)
  const pushes1967ImplSlot = proxySlots.implementation
  const pushes1967BeaconSlot = proxySlots.beacon

  for (const { opcode: op } of walkBytecode(scan)) {
    if (op === 0x55) counts.sstore += 1
    else if (op === 0x54) counts.sload += 1
    else if (op === 0xf1) counts.call += 1
    else if (op === 0xfa) counts.staticcall += 1
    else if (op === 0xf4) {
      counts.delegatecall += 1
      hasDelegateCall = true
    } else if (op === 0xa1) counts.log1 += 1
    else if (op === 0xa2) counts.log2 += 1
    else if (op === 0xa3) counts.log3 += 1
    else if (op === 0xa4) counts.log4 += 1
  }

  let proxyKind: ProxyKind
  let proxyTarget: string | undefined
  const delegation = parseEip7702Delegation(code)
  const minimalProxy = parseEip1167Proxy(code)
  if (delegation !== undefined) {
    proxyKind = 'EIP-7702'
    proxyTarget = delegation.toString().toLowerCase()
  } else if (minimalProxy !== undefined) {
    proxyKind = 'EIP-1167'
    proxyTarget = minimalProxy.toString().toLowerCase()
  } else if (hasDelegateCall && pushes1967ImplSlot) {
    proxyKind = 'EIP-1967'
  } else if (hasDelegateCall && pushes1967BeaconSlot) {
    proxyKind = 'EIP-1967-Beacon'
  } else {
    proxyKind = undefined
  }

  return {
    implementedSelectors,
    bytecodeSize: code.length,
    truncated,
    proxyKind,
    proxyTarget,
    hasDelegateCall,
    pushes1967ImplSlot,
    pushes1967BeaconSlot,
    opcodeCounts: counts,
    interfaceFlags: classifyInterfaces(implementedSelectors),
  }
}

export function selectorLabel(sel: string): string {
  const row = lookupFunctionSelector(sel)
  return row !== undefined ? `${row.name}` : sel
}
