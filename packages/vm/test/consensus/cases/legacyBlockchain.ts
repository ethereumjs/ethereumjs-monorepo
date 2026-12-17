import assert from 'node:assert/strict'

import { cliForkToLegacyNetwork } from '../forks.ts'
import { getCommon } from '../legacyCommon.ts'

import { runBlockchainTest } from './legacyBlockchainRunner.ts'

import type { KZG as microEthKZG } from 'micro-eth-signer/kzg.js'
import type { BlockchainTestFixtureData, ConsensusTestCase } from '../types.ts'

export async function runLegacyBlockchainTest(
  testCase: ConsensusTestCase,
  kzg: microEthKZG,
  binary = false,
) {
  const network = cliForkToLegacyNetwork(testCase.fork)
  const common = getCommon(network, kzg)
  const options = {
    forkConfigTestSuite: network,
    common,
    bls: undefined,
    bn254: undefined,
    profile: false,
    debug: false,
    testCount: 0,
    binary,
  }
  await runBlockchainTest(options, testCase.data as BlockchainTestFixtureData)
}
