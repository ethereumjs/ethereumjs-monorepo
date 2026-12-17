#!/usr/bin/env node
/**
 * GitHub Release script for EthereumJS monorepo packages (runs natively via Node 22.18+ / Node 26, no tsx)
 *
 * Creates per-package GitHub releases (`@ethereumjs/<pkg>@<version>`, `--latest=false`)
 * plus the round-level hub release (`v<version>` from root CHANGELOG.md, `--latest`).
 * Fails hard before creating any release if a CHANGELOG section is missing or empty.
 *
 * Usage:
 *   node scripts/release-github.ts --version=<version> [--start-with=<package|round>] [--yes] [--interactive]
 *
 * Examples:
 *   node scripts/release-github.ts --version=10.2.0
 *   node scripts/release-github.ts --version=10.2.0 --yes
 *   node scripts/release-github.ts --version=10.2.0 --start-with=evm
 *   node scripts/release-github.ts --version=10.2.0 --start-with=round
 *
 * Options:
 *   --version=<version>           Version to release (required)
 *   --start-with=<package|round>  Resume from a package in ACTIVE_PACKAGES, or "round" for the hub only
 *   --yes, -y                     Create all queued releases without prompting
 *   --interactive, -i             Confirm each release one by one
 *
 * Authentication:
 *   Set GITHUB_TOKEN environment variable or be authenticated via `gh` CLI.
 */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import * as readline from 'node:readline'
import { fileURLToPath } from 'node:url'

import { ACTIVE_PACKAGES, INDEPENDENT_PACKAGES } from './release-packages.ts'

const REPO_OWNER = 'ethereumjs'
const REPO_NAME = 'ethereumjs-monorepo'
const TARGET_BRANCH = 'master'
const ROUND_SENTINEL = 'round'

interface ParsedArgs {
  version: string
  startWith?: string
  yes: boolean
  interactive: boolean
}

interface PreparedRelease {
  key: string
  tag: string
  title: string
  latest: boolean
  releaseNotes: string
}

function printUsage(): void {
  console.error(
    'Usage: node scripts/release-github.ts --version=<version> [--start-with=<package|round>] [--yes] [--interactive]',
  )
  console.error('')
  console.error('Options:')
  console.error('  --version=<version>           Version to release (required)')
  console.error(
    '  --start-with=<package|round>  Resume from an active package, or "round" for the hub release only',
  )
  console.error('  --yes, -y                     Create all releases without prompting')
  console.error('  --interactive, -i             Confirm each release one by one')
  console.error('  -h, --help                    Show this help message')
  console.error('')
  console.error('Authentication:')
  console.error('  Set GITHUB_TOKEN environment variable or be authenticated via `gh` CLI.')
}

function parseArgs(): ParsedArgs {
  const args = process.argv.slice(2)

  if (args.includes('--help') || args.includes('-h')) {
    printUsage()
    process.exit(0)
  }

  const versionArg = args.find((arg) => arg.startsWith('--version='))
  const startWithArg = args.find((arg) => arg.startsWith('--start-with='))

  const version = versionArg?.split('=')[1]
  const startWith = startWithArg?.split('=')[1]
  const yes = args.includes('--yes') || args.includes('-y')
  const interactive = args.includes('--interactive') || args.includes('-i')

  if (!version) {
    printUsage()
    process.exit(1)
  }

  if (startWith && INDEPENDENT_PACKAGES.includes(startWith)) {
    console.error(
      `Error: "${startWith}" is an independent package with its own release cadence and cannot be released by release-github.ts`,
    )
    process.exit(1)
  }
  if (startWith && startWith !== ROUND_SENTINEL && !ACTIVE_PACKAGES.includes(startWith)) {
    console.error(`Error: Unknown --start-with target "${startWith}"`)
    console.error(`Valid targets: ${ACTIVE_PACKAGES.join(', ')}, ${ROUND_SENTINEL}`)
    process.exit(1)
  }

  return { version, startWith, yes, interactive }
}

async function prompt(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  })

  return new Promise((resolvePrompt) => {
    rl.question(question, (answer) => {
      rl.close()
      resolvePrompt(answer.trim().toLowerCase())
    })
  })
}

async function confirm(message: string): Promise<boolean> {
  const answer = await prompt(`${message} [y/N] `)
  return answer === 'y' || answer === 'yes'
}

/**
 * Extract release notes for a specific version from a CHANGELOG.md file.
 * Accepts `## 10.2.0 - 2026-12-17` or `## v10.2.0 - 2026-12-17`.
 * Throws if the version header is missing or has an empty body.
 */
export function extractReleaseNotes(changelogPath: string, version: string): string {
  const content = readFileSync(changelogPath, 'utf-8')
  const lines = content.split('\n')

  let foundHeader = false
  let capturing = false
  const releaseNotes: string[] = []

  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (capturing) {
        break
      }
      const versionMatch = line.match(
        /^## v?(\d+\.\d+\.\d+(?:-[^\s]+)?)\s*-\s*\d{4}-\d{2}-\d{2}\s*$/,
      )
      if (versionMatch && versionMatch[1] === version) {
        foundHeader = true
        capturing = true
        continue
      }
    }

    if (capturing) {
      releaseNotes.push(line)
    }
  }

  while (releaseNotes.length > 0 && releaseNotes[0].trim() === '') {
    releaseNotes.shift()
  }
  while (releaseNotes.length > 0 && releaseNotes[releaseNotes.length - 1].trim() === '') {
    releaseNotes.pop()
  }

  if (!foundHeader) {
    throw new Error(`Missing "## ${version} - YYYY-MM-DD" section in ${changelogPath}`)
  }

  if (releaseNotes.length === 0) {
    throw new Error(`Empty release notes for version ${version} in ${changelogPath}`)
  }

  return releaseNotes.join('\n')
}

function createGitHubRelease(release: PreparedRelease, tempDir: string): void {
  const notesFile = join(tempDir, `${release.key}.md`)
  writeFileSync(notesFile, release.releaseNotes, 'utf-8')

  const result = spawnSync(
    'gh',
    [
      'release',
      'create',
      release.tag,
      '--repo',
      `${REPO_OWNER}/${REPO_NAME}`,
      '--title',
      release.title,
      '--target',
      TARGET_BRANCH,
      `--latest=${release.latest ? 'true' : 'false'}`,
      '--notes-file',
      notesFile,
    ],
    { stdio: 'inherit' },
  )

  if (result.status !== 0) {
    throw new Error(`gh release create exited with code ${result.status ?? 'unknown'}`)
  }
}

async function main(): Promise<void> {
  const { version, startWith, yes, interactive } = parseArgs()

  console.log('\n' + '='.repeat(60))
  console.log('EthereumJS GitHub Release Script')
  console.log('='.repeat(60))
  console.log(`Version: ${version}`)
  console.log(`Target branch: ${TARGET_BRANCH}`)
  console.log(`Repository: ${REPO_OWNER}/${REPO_NAME}`)
  if (startWith) {
    console.log(`Starting with: ${startWith}`)
  }
  console.log('='.repeat(60) + '\n')

  const authResult = spawnSync('gh', ['auth', 'status'], { stdio: 'pipe' })
  if (authResult.status !== 0) {
    console.error('❌ GitHub CLI (gh) is not authenticated.')
    console.error('   Please run `gh auth login` or set GITHUB_TOKEN environment variable.')
    process.exit(1)
  }

  const rootPath = process.cwd()
  const packagesPath = join(rootPath, 'packages')

  const packagesToProcess =
    startWith === ROUND_SENTINEL
      ? []
      : startWith
        ? ACTIVE_PACKAGES.slice(ACTIVE_PACKAGES.indexOf(startWith))
        : [...ACTIVE_PACKAGES]

  // Validate and load every CHANGELOG section (packages + root round hub) before creating any release.
  const prepared: PreparedRelease[] = []
  const validationErrors: string[] = []

  for (const packageName of packagesToProcess) {
    const changelogPath = join(packagesPath, packageName, 'CHANGELOG.md')
    try {
      const releaseNotes = extractReleaseNotes(changelogPath, version)
      const fullPackageName = `@ethereumjs/${packageName}`
      prepared.push({
        key: packageName,
        tag: `${fullPackageName}@${version}`,
        title: `${fullPackageName} v${version}`,
        latest: false,
        releaseNotes,
      })
    } catch (error) {
      validationErrors.push(`  - ${packageName}: ${(error as Error).message}`)
    }
  }

  const rootChangelogPath = join(rootPath, 'CHANGELOG.md')
  try {
    const roundNotes = extractReleaseNotes(rootChangelogPath, version)
    prepared.push({
      key: ROUND_SENTINEL,
      tag: `v${version}`,
      title: `EthereumJS v${version}`,
      latest: true,
      releaseNotes: roundNotes,
    })
  } catch (error) {
    validationErrors.push(`  - root CHANGELOG.md (round hub): ${(error as Error).message}`)
  }

  if (validationErrors.length > 0) {
    console.error('❌ CHANGELOG validation failed — aborting before creating any GitHub release:\n')
    for (const msg of validationErrors) {
      console.error(msg)
    }
    console.error('')
    process.exit(1)
  }

  console.log(`📦 Ready to create ${prepared.length} GitHub release(s):\n`)
  for (const rel of prepared) {
    const lineCount = rel.releaseNotes.split('\n').length
    const firstLine = rel.releaseNotes.split('\n').find((l) => l.trim().length > 0) ?? ''
    const preview = firstLine.length > 56 ? `${firstLine.slice(0, 53)}...` : firstLine
    const latestBadge = rel.latest ? ' [LATEST]' : ''
    console.log(`  - ${rel.tag}${latestBadge} (${lineCount} lines) — ${preview}`)
  }
  console.log('')

  let perReleaseConfirm = interactive
  if (!yes && !interactive) {
    const answer = await prompt(
      `Create all ${prepared.length} GitHub release(s)? [y/N/i(nteractive)] `,
    )
    if (answer === 'i' || answer === 'interactive') {
      perReleaseConfirm = true
    } else if (answer !== 'y' && answer !== 'yes') {
      console.log('Aborted.\n')
      process.exit(0)
    }
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'ethereumjs-gh-release-'))
  let successCount = 0
  let skipCount = 0
  let failCount = 0

  try {
    for (let i = 0; i < prepared.length; i++) {
      const rel = prepared[i]
      console.log(`\n${'─'.repeat(50)}`)
      console.log(`📦 ${rel.tag}${rel.latest ? ' [LATEST]' : ''} (${i + 1}/${prepared.length})`)
      console.log('─'.repeat(50))

      if (perReleaseConfirm) {
        const ok = await confirm(`  Create release ${rel.tag}?`)
        if (!ok) {
          console.log('  ⏭️  Skipped')
          skipCount++
          continue
        }
      }

      try {
        createGitHubRelease(rel, tempDir)
        console.log(`  ✅ Created ${rel.tag}`)
        successCount++
      } catch (error) {
        console.error(`  ❌ Failed to create ${rel.tag}: ${(error as Error).message}`)
        failCount++

        const next = prepared[i + 1]
        if (next && !yes) {
          const cont = await confirm('\n  Continue with remaining releases?')
          if (!cont) {
            console.log(
              `\n  To resume, run: node scripts/release-github.ts --version=${version} --start-with=${next.key}`,
            )
            break
          }
        }
      }
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }

  console.log('\n' + '='.repeat(60))
  console.log('📊 Summary:')
  console.log(`   ✅ Created: ${successCount}`)
  console.log(`   ⏭️  Skipped: ${skipCount}`)
  console.log(`   ❌ Failed: ${failCount}`)
  console.log('='.repeat(60) + '\n')

  if (failCount > 0) {
    process.exit(1)
  }
}

const isDirectRun =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])

if (isDirectRun) {
  main().catch((error) => {
    console.error('Fatal error:', error)
    process.exit(1)
  })
}
