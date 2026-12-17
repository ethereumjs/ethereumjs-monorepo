import { readFileSync, readdirSync } from 'node:fs'
import * as path from 'path'

import {
  legacyTestsFetchHint,
  legacyTestsSliceReady,
  legacyTestsTreeRoot,
} from './legacyTestsPaths.ts'

import type { Dirent } from 'node:fs'

const falsePredicate = () => false

/**
 * Root of the pinned ethereum/tests sparse checkout (TransactionTests + optional BlockchainTests).
 */
export const DEFAULT_TESTS_PATH = legacyTestsTreeRoot()

function assertTransactionTestsReady(): void {
  if (!legacyTestsSliceReady('transaction')) {
    throw new Error(legacyTestsFetchHint('transaction'))
  }
}

function matchesFileFilter(fileName: string, fileFilter: RegExp | string[]): boolean {
  if (Array.isArray(fileFilter)) {
    return fileFilter.some((pattern) => fileName === pattern || fileName.endsWith(pattern))
  }
  return fileFilter.test(fileName)
}

function shouldExcludeDirectory(dirName: string, excludeDir: RegExp | string[]): boolean {
  if (Array.isArray(excludeDir)) {
    return excludeDir.some((name) => dirName === name)
  }
  return excludeDir.test(dirName)
}

function collectTransactionTestFiles(
  rootDir: string,
  fileFilter: RegExp | string[],
  excludeDir: RegExp | string[],
): string[] {
  const files: string[] = []

  const walk = (dir: string) => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!shouldExcludeDirectory(entry.name, excludeDir)) {
          walk(fullPath)
        }
        continue
      }
      if (entry.isFile() && matchesFileFilter(entry.name, fileFilter)) {
        files.push(fullPath)
      }
    }
  }

  walk(rootDir)
  return files
}

/**
 * Returns the list of test files matching the given parameters from cached ethereum/tests TransactionTests
 * @param onFile a callback for each file
 * @param fileFilter a {@code RegExp} or array to specify filenames to operate on
 * @param skipPredicate a filtering function for test names
 * @param directory the directory inside the {@code tests/} directory to use
 * @param excludeDir a {@code RegExp} or array to specify directories to ignore
 * @returns the list of test files
 */
export async function getTests(
  onFile: Function,
  fileFilter: RegExp | string[] = /.json$/,
  skipPredicate: (...args: any[]) => boolean = falsePredicate,
  directory: string,
  excludeDir: RegExp | string[] = [],
): Promise<string[]> {
  assertTransactionTestsReady()
  const testsRoot = path.join(DEFAULT_TESTS_PATH, directory)
  const filePaths = collectTransactionTestFiles(testsRoot, fileFilter, excludeDir)

  for (const fileName of filePaths) {
    const content = readFileSync(fileName, 'utf8')
    const subDir = fileName.slice(testsRoot.length + 1)
    const parsedFileName = path.parse(fileName).name
    const testsByName = JSON.parse(content)
    const testNames = Object.keys(testsByName)
    for (const testName of testNames) {
      if (skipPredicate(testName, testsByName[testName]) === false) {
        await onFile(parsedFileName, subDir, testName, testsByName[testName])
      }
    }
  }

  return filePaths
}
