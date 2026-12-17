/**
 * Caller-injected KZG backend for EIP-4844 blobs and EIP-7594 peerdas cells.
 *
 * EthereumJS does not ship a trusted setup; wire an implementation through tx `customCrypto.kzg`.
 */
export interface KZG {
  // eip-4844
  blobToKzgCommitment(blob: string): string
  computeBlobProof(blob: string, commitment: string): string
  verifyProof(polynomialKZG: string, z: string, y: string, KZGProof: string): boolean
  verifyBlobProofBatch(
    blobs: string[],
    expectedKZGCommitments: string[],
    KZGProofs: string[],
  ): boolean
  // eip-7594
  computeCells(blob: string): string[]
  computeCellsAndProofs(blob: string): [string[], string[]]
  recoverCellsAndProofs(indices: number[], cells: string[]): [string[], string[]]
  verifyCellKzgProofBatch(
    commitments: string[],
    indices: number[],
    cells: string[],
    proofs: string[],
  ): boolean
}
