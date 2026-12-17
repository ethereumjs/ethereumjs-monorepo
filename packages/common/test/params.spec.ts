import { assert, describe, it } from 'vitest'

import { Common, Hardfork, Mainnet } from '../src/index.ts'

import { paramsTest } from './data/paramsTest.ts'

describe('[Common]: Parameter instantiation / params option / Updates', () => {
  it('Param option', () => {
    const c = new Common({ chain: Mainnet, params: paramsTest })
    let msg = 'Should also work with parameters passed with params option'
    assert.strictEqual(c.param('bn254AddGas'), BigInt(150), msg)

    const params = {
      1679: {
        bn254AddGas: 250,
      },
    }
    c.updateParams(params)
    msg = 'Should update parameter on updateParams() and properly rebuild cache'
    assert.strictEqual(c.param('bn254AddGas'), BigInt(250), msg)

    c.resetParams(params)
    msg = 'Should reset all parameters on resetParams() and properly rebuild cache'
    assert.strictEqual(c.param('bn254AddGas'), BigInt(250), msg)
    assert.throws(() => {
      c.param('bn254MulGas')
    })

    msg = 'Should not side-manipulate the original params file during updating internally'
    assert.strictEqual(paramsTest['1679']['bn254AddGas'], 150)
  })
})

describe('[Common]: Parameter access for param(), paramByHardfork()', () => {
  it('Basic usage', () => {
    const c = new Common({ chain: Mainnet, params: paramsTest, eips: [2537] })
    let msg = 'Should return correct value when HF directly provided'
    assert.strictEqual(c.paramByHardfork('bn254AddGas', 'byzantium'), BigInt(500), msg)

    msg = 'Should return correct value for HF set in class'
    c.setHardfork(Hardfork.Byzantium)
    assert.strictEqual(c.param('bn254AddGas'), BigInt(500), msg)
    c.setHardfork(Hardfork.Istanbul)
    assert.strictEqual(c.param('bn254AddGas'), BigInt(150), msg)
    c.setHardfork(Hardfork.MuirGlacier)
    assert.strictEqual(c.param('bn254AddGas'), BigInt(150), msg)

    assert.throws(() => {
      c.paramByHardfork('notExistingValue', 'byzantium')
    })

    /*
    // Manual test since no test triggering EIP config available
    // TODO: recheck on addition of new EIP configs
    // To run please manually add an "ecAdd" entry with value 12345 to EIP2537 config
    // and uncomment the test
    msg = 'EIP config should take precedence over HF config'
    assert.strictEqual(c.param('bn254AddGas'), 12345, msg)
    */
  })

  it('Error cases for param(), paramByHardfork()', () => {
    const c = new Common({ chain: Mainnet, params: paramsTest })

    c.setHardfork(Hardfork.Byzantium)
    assert.strictEqual(
      c.param('bn254AddGas'),
      BigInt(500),
      'Should return correct value for HF set in class',
    )
  })

  it('Parameter updates', () => {
    const c = new Common({ chain: Mainnet, params: paramsTest })

    let msg = 'Should return correct value for chain start'
    assert.strictEqual(
      c.paramByHardfork('minerReward', 'chainstart'),
      BigInt(5000000000000000000),
      msg,
    )

    msg = 'Should reflect HF update changes'
    assert.strictEqual(
      c.paramByHardfork('minerReward', 'byzantium'),
      BigInt(3000000000000000000),
      msg,
    )

    msg = 'Should return updated sstore gas prices for constantinople'
    assert.strictEqual(c.paramByHardfork('netSstoreNoopGas', 'constantinople'), BigInt(200), msg)

    msg = 'Should nullify SSTORE related values for petersburg'
    assert.strictEqual(c.paramByHardfork('netSstoreNoopGas', 'petersburg'), BigInt(0), msg)
  })

  it('Access by block number, paramByBlock()', () => {
    const c = new Common({ chain: Mainnet, hardfork: Hardfork.Byzantium, params: paramsTest })
    let msg = 'Should correctly translate block numbers into HF states (updated value)'
    assert.strictEqual(c.paramByBlock('minerReward', 4370000), BigInt(3000000000000000000), msg)

    msg = 'Should correctly translate block numbers into HF states (original value)'
    assert.strictEqual(c.paramByBlock('minerReward', 4369999), BigInt(5000000000000000000), msg)
  })

  it('Access on copied Common instances', () => {
    const c = new Common({ chain: Mainnet, hardfork: Hardfork.Shanghai, params: paramsTest })
    let msg = 'Should correctly access param with param() on original Common'
    assert.strictEqual(c.param('minerReward'), BigInt(2000000000000000000), msg)

    const cCopy = c.copy()
    cCopy.setHardfork(Hardfork.Chainstart)

    msg = 'Should correctly access param with param() on copied Common with hardfork changed'
    assert.strictEqual(cCopy.param('minerReward'), BigInt(5000000000000000000), msg)

    msg =
      'Should correctly access param with param() on original Common after copy and HF change on copied Common'
    assert.strictEqual(c.param('minerReward'), BigInt(2000000000000000000), msg)
  })

  it('EIP param access, paramByEIP()', () => {
    const c = new Common({ chain: Mainnet, params: paramsTest })

    assert.throws(() => {
      c.paramByEIP('notExistingValue', 1559)
    })
    assert.throws(() => {
      c.paramByEIP('notExistingValue', 2537)
    })

    const UNSUPPORTED_EIP = 1000000
    const f = function () {
      c.paramByEIP('bls12381G1AddGas', UNSUPPORTED_EIP)
    }
    let msg = 'Should throw for using paramByEIP() with an unsupported EIP'
    assert.throws(f, /not supported$/, undefined, msg)

    msg = 'Should return bls12381G1AddGas gas price for EIP2537'
    assert.strictEqual(c.paramByEIP('bls12381G1AddGas', 2537), BigInt(500), msg)
  })

  it('paramNumber(), configVersion, and hardforkRank()', () => {
    const c = new Common({ chain: Mainnet, hardfork: Hardfork.Berlin, params: paramsTest })
    assert.strictEqual(c.paramNumber('bn254AddGas'), 150)
    assert.throws(() => c.paramNumber('notExistingValue'), /Missing parameter value/)
    // Huge param (> Number.MAX_SAFE_INTEGER) rejects via paramNumber()
    c.updateParams({ 1: { bn254Huge: 2 ** 60 } })
    assert.throws(() => c.paramNumber('bn254Huge'), /not a safe integer/)

    const v0 = c.configVersion
    c.setHardfork(Hardfork.Berlin) // no-op
    assert.strictEqual(c.configVersion, v0)

    c.setHardfork(Hardfork.London)
    const v1 = c.configVersion
    assert.isAbove(v1, v0)
    assert.isAbove(c.hardforkRank(), c.hardforkRank(Hardfork.Berlin))
    assert.strictEqual(c.hardforkRank('nonexistent'), -1)

    c.setEIPs([3855])
    const v2 = c.configVersion
    assert.isAbove(v2, v1)

    c.updateParams({ 1679: { bn254AddGas: 123 } })
    const v3 = c.configVersion
    assert.isAbove(v3, v2)
    assert.strictEqual(c.paramNumber('bn254AddGas'), 123)

    const cCopy = c.copy()
    cCopy.resetParams({ 1679: { bn254AddGas: 456 } })
    assert.strictEqual(cCopy.paramNumber('bn254AddGas'), 456)
    assert.isAbove(cCopy.configVersion, v3)
    // Original instance stays isolated
    assert.strictEqual(c.paramNumber('bn254AddGas'), 123)
    assert.strictEqual(c.configVersion, v3)
  })
})
