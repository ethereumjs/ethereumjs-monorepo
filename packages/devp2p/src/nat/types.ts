import type { ExternalNatHint } from '../dpt/externalEndpoint.ts'

export type NatConfig = { mode: 'auto' | 'none' | 'igd' | 'pmp' } | { mode: 'extip'; ip: string }

export type NatReachability = 'unknown' | 'public' | 'port_mapped' | 'nat'

export type NatMappingResult = {
  reachability: NatReachability
  externalIp?: string
  mappedTcpPort?: number
  mappedUdpPort?: number
  source?: 'pmp' | 'igd' | 'extip'
  natHint?: ExternalNatHint
}

export interface NatMapper {
  start(signal: AbortSignal): Promise<NatMappingResult | undefined>
  stop(): Promise<void>
}
