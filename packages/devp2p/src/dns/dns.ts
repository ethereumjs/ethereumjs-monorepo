import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'
import debugDefault from 'debug'
import * as dns from 'dns'

import { ENR } from './enr.ts'

import type { Common } from '@ethereumjs/common'
import type { DNSOptions, PeerInfo } from '../types.ts'

const debug = debugDefault('devp2p:dns:dns')

type SearchContext = {
  domain: string
  publicKey: string
  visits: { [key: string]: boolean }
}

/** EIP-1459 DNS discovery client that walks ENR trees and returns verified peer records. */
export const SEEN_DNS_ADDRESS_CAP = 500
export const SEEN_DNS_TTL_MS = 180_000

export class DNS {
  protected _DNSTreeCache: { [key: string]: string }
  protected readonly _resolveTxt?: (hostname: string) => Promise<string[][]>
  protected readonly _errorTolerance: number = 10
  /** Dedupe ENR TCP endpoints across successive {@link getPeers} calls so full trees are walked before repeating. */
  protected _seenAddresses = new Map<string, number>()

  protected _common?: Common

  private DEBUG: boolean

  constructor(options: DNSOptions = {}) {
    this._DNSTreeCache = {}
    this._resolveTxt = options.resolveTxt

    if (
      this._resolveTxt === undefined &&
      typeof options.dnsServerAddress === 'string' &&
      options.dnsServerAddress.length > 0
    ) {
      dns.promises.setServers([options.dnsServerAddress])
    }

    this._common = options.common

    this.DEBUG = globalThis.process?.env?.DEBUG?.includes('ethjs') ?? false
  }

  /**
   * Returns a list of verified peers listed in an EIP-1459 DNS tree. Method may
   * return fewer peers than requested if `maxQuantity` is larger than the number
   * of ENR records or the number of errors/duplicate peers encountered by randomized
   * search exceeds `maxQuantity` plus the `errorTolerance` factor.
   *
   * @param {number}        maxQuantity  max number to get
   * @param {string[]}        dnsNetworks enrTree strings (See EIP-1459 for format)
   * @return {PeerInfo}
   */
  async getPeers(maxQuantity: number, dnsNetworks: string[]): Promise<PeerInfo[]> {
    let totalSearches: number = 0
    const peers: PeerInfo[] = []

    const networkIndex = Math.floor(Math.random() * dnsNetworks.length)
    const { publicKey, domain } = ENR.parseTree(dnsNetworks[networkIndex])
    if (publicKey === undefined || domain === undefined) {
      throw EthereumJSErrorWithoutCode('Could not parse ENR tree entry')
    }

    while (peers.length < maxQuantity && totalSearches < maxQuantity * 3 + this._errorTolerance) {
      const context: SearchContext = {
        domain,
        publicKey,
        visits: {},
      }

      const peer = await this._search(domain, context)

      if (this._isNewPeer(peer, peers) && this._rememberDnsPeerAddress(peer)) {
        peers.push(peer)
        if (this.DEBUG) {
          debug(`got new peer candidate from DNS address=${peer.address}`)
        }
      }

      totalSearches++
    }
    return peers
  }

  /**
   * Runs a recursive, randomized descent of the DNS tree to retrieve a single
   * ENR record as a PeerInfo object. Returns null if parsing or DNS resolution fails.
   *
   * @param  {string}        subdomain
   * @param  {SearchContext} context
   * @return {PeerInfo | null}
   */
  private async _search(subdomain: string, context: SearchContext): Promise<PeerInfo | null> {
    let entry: string
    try {
      entry = await this._getTXTRecord(subdomain, context)
    } catch (error: unknown) {
      if (this.DEBUG) {
        const msg = error instanceof Error ? error.message : String(error)
        debug(`DNS TXT lookup failed at ${subdomain}: ${msg}`)
      }
      return null
    }
    context.visits[subdomain] = true

    let next: string
    let branches: string[]

    try {
      switch (this._getEntryType(entry)) {
        case ENR.ROOT_PREFIX:
          next = ENR.parseAndVerifyRoot(entry, context.publicKey, this._common)
          return await this._search(next, context)
        case ENR.BRANCH_PREFIX:
          branches = ENR.parseBranch(entry)
          next = this._selectRandomPath(branches, context)
          return await this._search(next, context)
        case ENR.RECORD_PREFIX:
          return ENR.parseAndVerifyRecord(entry, this._common)
        default:
          return null
      }
    } catch (error: any) {
      if (this.DEBUG) {
        debug(`Errored searching DNS tree at subdomain ${subdomain}: ${error}`)
      }
      return null
    }
  }

  private _getEntryType(entry: string): string {
    if (entry.startsWith(ENR.ROOT_PREFIX)) return ENR.ROOT_PREFIX
    if (entry.startsWith(ENR.BRANCH_PREFIX)) return ENR.BRANCH_PREFIX
    if (entry.startsWith(ENR.RECORD_PREFIX)) return ENR.RECORD_PREFIX

    return ''
  }

  /**
   * Returns a randomly selected subdomain string from the list provided by a branch
   * entry record.
   *
   * The client must track subdomains which are already resolved to avoid
   * going into an infinite loop b/c branch entries can contain
   * circular references. It’s in the client’s best interest to traverse the
   * tree in random order.
   *
   * @param {string[]}      branches
   * @param {SearchContext} context
   * @return {String}       subdomain
   */
  private _selectRandomPath(branches: string[], context: SearchContext): string {
    // Identify domains already visited in this traversal of the DNS tree.
    // Then filter against them to prevent cycles.
    const circularRefs: { [key: number]: boolean } = {}
    for (const [idx, subdomain] of branches.entries()) {
      if (context.visits[subdomain]) {
        circularRefs[idx] = true
      }
    }
    // If all possible paths are circular...
    if (Object.keys(circularRefs).length === branches.length) {
      throw EthereumJSErrorWithoutCode('Unresolvable circular path detected')
    }

    // Randomly select a viable path
    let index
    do {
      index = Math.floor(Math.random() * branches.length)
    } while (circularRefs[index])

    return branches[index]
  }

  /**
   * Retrieves the TXT record stored at a location from either
   * this DNS tree cache or via Node's DNS api
   *
   * @param  {string}             subdomain
   * @param  {SearchContext = {}} context
   * @return {string}
   */
  private async _getTXTRecord(subdomain: string, context: SearchContext): Promise<string> {
    if (this._DNSTreeCache[subdomain]) {
      return this._DNSTreeCache[subdomain]
    }

    // Location is either the top level tree entry host or a subdomain of it.
    const location =
      subdomain !== context.domain ? `${subdomain}.${context.domain}` : context.domain

    const response =
      this._resolveTxt !== undefined
        ? await this._resolveTxt(location)
        : await dns.promises.resolve(location, 'TXT')

    if (response.length === 0)
      throw EthereumJSErrorWithoutCode('Received empty result array while fetching TXT record')
    if (response[0].length === 0) throw EthereumJSErrorWithoutCode('Received empty TXT record')
    // Branch entries can be an array of strings of comma delimited subdomains, with
    // some subdomain strings split across the array elements
    // (e.g btw end of arr[0] and beginning of arr[1])
    const result = response[0].length > 1 ? response[0].join('') : response[0][0]

    this._DNSTreeCache[subdomain] = result
    return result
  }

  /**
   * Returns false if candidate peer already exists in the
   * current collection of peers.
   * Returns true otherwise.
   * Also acts as a typeguard for peer
   *
   * @param  {PeerInfo}   peer
   * @param  {PeerInfo[]} peers
   * @return {boolean}
   */
  private _isNewPeer(peer: PeerInfo | null, peers: PeerInfo[]): peer is PeerInfo {
    if (peer === null || peer.address === undefined) return false

    for (const existingPeer of peers) {
      if (peer.address === existingPeer.address) {
        return false
      }
    }

    return true
  }

  private _rememberDnsPeerAddress(peer: PeerInfo): boolean {
    if (peer.address === undefined || peer.tcpPort === undefined) return true
    const key = `${peer.address}:${peer.tcpPort}`
    const now = Date.now()
    const seenAt = this._seenAddresses.get(key)
    if (seenAt !== undefined && now - seenAt < SEEN_DNS_TTL_MS) return false
    this._seenAddresses.set(key, now)
    if (this._seenAddresses.size >= SEEN_DNS_ADDRESS_CAP) {
      for (const [seenKey, ts] of this._seenAddresses) {
        if (now - ts >= SEEN_DNS_TTL_MS) this._seenAddresses.delete(seenKey)
      }
      if (this._seenAddresses.size >= SEEN_DNS_ADDRESS_CAP) {
        this._seenAddresses.clear()
      }
    }
    return true
  }

  /**
   * Only used for testing. A stopgap to enable successful
   * TestDouble mocking of the native `dns` module.
   * @param {any} mock TestDouble fn
   */
  __setNativeDNSModuleResolve(mock: any) {
    dns.promises.resolve = mock.resolve
  }
}
