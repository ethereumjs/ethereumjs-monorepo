**@ethereumjs/evm**

***

# @ethereumjs/evm

## Classes

- [BinaryTreeAccessWitness](classes/BinaryTreeAccessWitness.md)
- [EVM](classes/EVM.md)
- [EVMError](classes/EVMError.md)
- [EVMMockBlockchain](classes/EVMMockBlockchain.md)
- [EVMPerformanceLogger](classes/EVMPerformanceLogger.md)
- [MCLBLS](classes/MCLBLS.md)
- [Message](classes/Message.md)
- [NobleBLS](classes/NobleBLS.md)
- [NobleBN254](classes/NobleBN254.md)
- [RustBN254](classes/RustBN254.md)
- [Timer](classes/Timer.md)

## Interfaces

- [EVMInterface](interfaces/EVMInterface.md)
- [EVMMockBlockchainInterface](interfaces/EVMMockBlockchainInterface.md)
- [EVMOpts](interfaces/EVMOpts.md)
- [EVMResult](interfaces/EVMResult.md)
- [EVMRunCallOpts](interfaces/EVMRunCallOpts.md)
- [EVMRunCodeOpts](interfaces/EVMRunCodeOpts.md)
- [ExecResult](interfaces/ExecResult.md)
- [InterpreterStep](interfaces/InterpreterStep.md)
- [LogEvent](interfaces/LogEvent.md)
- [PrecompileFunc](interfaces/PrecompileFunc.md)
- [PrecompileInput](interfaces/PrecompileInput.md)

## Type Aliases

- [AddPrecompile](type-aliases/AddPrecompile.md)
- [BinaryChunkAccessEvent](type-aliases/BinaryChunkAccessEvent.md)
- [BinaryStemAccessEvent](type-aliases/BinaryStemAccessEvent.md)
- [BinaryStemMeta](type-aliases/BinaryStemMeta.md)
- [BytecodeInstruction](type-aliases/BytecodeInstruction.md)
- [CustomPrecompile](type-aliases/CustomPrecompile.md)
- [DecodedRevertReason](type-aliases/DecodedRevertReason.md)
- [DeletePrecompile](type-aliases/DeletePrecompile.md)
- [EVMBLSInterface](type-aliases/EVMBLSInterface.md)
- [EVMBN254Interface](type-aliases/EVMBN254Interface.md)
- [EVMPerformanceLogOutput](type-aliases/EVMPerformanceLogOutput.md)
- [Log](type-aliases/Log.md)
- [LogOrigin](type-aliases/LogOrigin.md)
- [SelfdestructMap](type-aliases/SelfdestructMap.md)

## Variables

- [EIP7708\_BURN\_TOPIC](variables/EIP7708_BURN_TOPIC.md)
- [EIP7708\_SYSTEM\_ADDRESS](variables/EIP7708_SYSTEM_ADDRESS.md)
- [EIP7708\_TRANSFER\_TOPIC](variables/EIP7708_TRANSFER_TOPIC.md)
- [paramsEVM](variables/paramsEVM.md)

## Functions

- [activeCostPerStateByte](functions/activeCostPerStateByte.md)
- [computeIntrinsicGasDimensions8037](functions/computeIntrinsicGasDimensions8037.md)
- [createEIP7708BurnLog](functions/createEIP7708BurnLog.md)
- [createEIP7708TransferLog](functions/createEIP7708TransferLog.md)
- [createEVM](functions/createEVM.md)
- [decodeBinaryAccessState](functions/decodeBinaryAccessState.md)
- [decodeEIP7708BurnLog](functions/decodeEIP7708BurnLog.md)
- [decodeEIP7708TransferLog](functions/decodeEIP7708TransferLog.md)
- [decodeEIP8024PairImmediate](functions/decodeEIP8024PairImmediate.md)
- [decodeEIP8024SingleImmediate](functions/decodeEIP8024SingleImmediate.md)
- [decodeRevertReason](functions/decodeRevertReason.md)
- [encodeEIP8024PairImmediate](functions/encodeEIP8024PairImmediate.md)
- [encodeEIP8024SingleImmediate](functions/encodeEIP8024SingleImmediate.md)
- [extractBytecodeSelectors](functions/extractBytecodeSelectors.md)
- [generateBinaryExecutionWitness](functions/generateBinaryExecutionWitness.md)
- [getActivePrecompiles](functions/getActivePrecompiles.md)
- [getOpcodesForHF](functions/getOpcodesForHF.md)
- [hasEip1967ProxySlots](functions/hasEip1967ProxySlots.md)
- [isEIP8024PairImmediateValid](functions/isEIP8024PairImmediateValid.md)
- [isEIP8024SingleImmediateValid](functions/isEIP8024SingleImmediateValid.md)
- [opcodeImmediateByteCount](functions/opcodeImmediateByteCount.md)
- [parseEip1167Proxy](functions/parseEip1167Proxy.md)
- [parseEip7702Delegation](functions/parseEip7702Delegation.md)
- [txExceedsAvailableBlockGas8037](functions/txExceedsAvailableBlockGas8037.md)
- [walkBytecode](functions/walkBytecode.md)
