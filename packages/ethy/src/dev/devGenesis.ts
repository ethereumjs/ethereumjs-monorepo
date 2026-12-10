import { devGethGenesisObject } from '../net/networkConfig.ts'

/** Well-known Hardhat / Anvil account #0 (unsafe — local testing only). */
export const DEV_ACCOUNT_0 = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266' as const
export const DEV_PRIVATE_KEY_0 =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as const

/** Well-known Hardhat / Anvil account #1 (unsafe — local testing only). */
export const DEV_ACCOUNT_1 = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8' as const
export const DEV_PRIVATE_KEY_1 =
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d' as const

/** Default `--dev` Geth genesis document (chain id 313370, Amsterdam at genesis). */
export function devGethGenesis(): Record<string, unknown> {
  return devGethGenesisObject()
}
