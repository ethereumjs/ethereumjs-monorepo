import { RECENT_FORKS } from './forks.ts'
import { loadManifestForSource } from './manifest.ts'
import { groupCasesByFile } from './select.ts'

import type { RunnerCliOptions } from './cli.ts'
import type { CaseResult, ConsensusTestCase } from './types.ts'

export type CaseCountSummary = {
  total: number
  fileCount: number
  byFork: Record<string, number>
  byFormat: Record<string, number>
}

export function summarizeCaseCounts(cases: ConsensusTestCase[]): CaseCountSummary {
  const byFork: Record<string, number> = {}
  const byFormat: Record<string, number> = {}
  for (const c of cases) {
    byFork[c.fork] = (byFork[c.fork] ?? 0) + 1
    byFormat[c.format] = (byFormat[c.format] ?? 0) + 1
  }
  return {
    total: cases.length,
    fileCount: groupCasesByFile(cases).size,
    byFork,
    byFormat,
  }
}

function formatForkScope(options: RunnerCliOptions): string {
  if (options.source === 'legacy') {
    return `legacy blockchain · ${options.legacyFork ?? 'Prague'}`
  }
  if (options.forkPreset === 'recent') {
    return `recent (${RECENT_FORKS.join(', ')})`
  }
  if (options.forkPreset === 'all') {
    return 'all EST forks'
  }
  const filter = options.forkFilter
  if (filter !== undefined && filter.size > 0) {
    const names = [...filter].sort()
    if (names.length <= 6) return names.join(', ')
    return `${names.slice(0, 5).join(', ')}, +${names.length - 5} more`
  }
  const manifest = loadManifestForSource(options.source)
  const source = manifest.sources[options.source]
  if (source?.kind === 'release' && source.defaultForks !== undefined) {
    return source.defaultForks.join(', ')
  }
  return '(index default)'
}

function formatSourceLine(options: RunnerCliOptions): string {
  if (options.fixtureRoot !== undefined) {
    return `${options.source} · local fixture-root`
  }
  if (options.source === 'legacy') return 'legacy'
  const manifest = loadManifestForSource(options.source)
  const source = manifest.sources[options.source]
  if (source?.kind === 'release') {
    return `${options.source} · ${source.tag}`
  }
  return options.source
}

function formatFormatLine(format: RunnerCliOptions['format']): string {
  if (format === 'all') return 'state + blockchain'
  if (format === 'state_tests') return 'state'
  return 'blockchain'
}

function padLabel(label: string, width = 12): string {
  return `${label}`.padEnd(width)
}

/** Inner width of every banner row, including rules. Field rows used to be one shorter and fork rows one longer. */
const BOX_INNER = 70

function boxRule(left: string, fill: string, right: string): string {
  return `${left}${fill.repeat(BOX_INNER)}${right}`
}

function boxRow(content: string): string {
  const text = content.length > BOX_INNER ? content.slice(0, BOX_INNER) : content
  return `║${text.padEnd(BOX_INNER)}║`
}

/** Compact fork breakdown for the banner (top forks by count). */
function forkBreakdown(byFork: Record<string, number>, maxLines = 6): string[] {
  return Object.entries(byFork)
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxLines)
    .map(([fork, n]) => `${fork}: ${n.toLocaleString('en-US')}`)
}

export function formatRunBanner(
  options: RunnerCliOptions,
  summary: CaseCountSummary,
  rootLabel: string,
): string {
  const field = (label: string, value: string) => boxRow(`  ${padLabel(label)}${value}`)
  const lines: string[] = []
  lines.push(boxRule('╔', '═', '╗'))
  lines.push(boxRow('  EthereumJS consensus run'))
  lines.push(boxRule('╠', '═', '╣'))
  lines.push(field('source', formatSourceLine(options)))
  lines.push(field('scope', formatForkScope(options)))
  lines.push(field('format', formatFormatLine(options.format)))
  if (options.shard !== undefined) {
    lines.push(field('shard', options.shard))
  }
  lines.push(field('workers', String(options.jobs)))
  if (options.rerunFailedPath !== undefined) {
    lines.push(field('rerun', options.rerunFailedPath))
  }
  lines.push(
    field(
      'selected',
      `${summary.total.toLocaleString('en-US')} cases · ${summary.fileCount.toLocaleString('en-US')} files`,
    ),
  )
  const breakdown = forkBreakdown(summary.byFork)
  if (breakdown.length > 0) {
    lines.push(boxRule('╟', '─', '╢'))
    for (const row of breakdown) {
      lines.push(boxRow(`    ${row}`))
    }
  }
  lines.push(boxRule('╚', '═', '╝'))
  const fixtureHint = rootLabel.length > 72 ? `…${rootLabel.slice(-71)}` : rootLabel
  lines.push(`fixtures: ${fixtureHint}`)
  return `${lines.join('\n')}\n\n`
}

export function printRunBanner(
  options: RunnerCliOptions,
  summary: CaseCountSummary,
  rootLabel: string,
): void {
  process.stdout.write(formatRunBanner(options, summary, rootLabel))
}

export function printRunStart(summary: CaseCountSummary, jobs: number): void {
  process.stdout.write(
    `▶ Executing ${summary.total.toLocaleString('en-US')} cases · ${summary.fileCount.toLocaleString('en-US')} files · ${jobs} worker${jobs === 1 ? '' : 's'}\n`,
  )
}

const CI_PROGRESS = process.env.GITHUB_ACTIONS === 'true' || process.stdout.isTTY !== true

/** Live progress for long CI runs (stdout, line-based in CI). */
export class ConsensusRunProgress {
  readonly #total: number
  readonly #jobs: number
  readonly #batchMode: boolean
  readonly #start = performance.now()
  #completed = 0
  #failed = 0
  #lastLogAt = 0
  #lastLoggedPct = -1

  constructor(total: number, jobs: number) {
    this.#total = total
    this.#jobs = jobs
    this.#batchMode = jobs > 1
  }

  /** One worker thread finished its file batch (parallel mode). */
  completeWorkerBatch(workerIndex: number, results: CaseResult[]): void {
    this.#completed += results.length
    this.#failed += results.filter((r) => !r.pass).length
    const elapsed = (performance.now() - this.#start) / 1000
    const pct = this.#pct()
    const rate = this.#completed / Math.max(elapsed, 0.001)
    process.stdout.write(
      `  ◆ worker ${workerIndex + 1}/${this.#jobs} batch done (+${results.length.toLocaleString('en-US')}) · ` +
        `${this.#completed.toLocaleString('en-US')}/${this.#total.toLocaleString('en-US')} (${pct}%) · ` +
        `${this.#failed} failed · ${elapsed.toFixed(0)}s · ${rate.toFixed(0)}/s\n`,
    )
    this.#lastLogAt = performance.now()
    this.#lastLoggedPct = pct
  }

  recordCase(result: CaseResult): void {
    this.#completed += 1
    if (!result.pass) this.#failed += 1
    this.#maybeLog(false)
  }

  finish(): void {
    if (this.#batchMode) {
      const elapsed = (performance.now() - this.#start) / 1000
      const rate = this.#completed / Math.max(elapsed, 0.001)
      process.stdout.write(
        `[consensus] done · ${this.#completed.toLocaleString('en-US')}/${this.#total.toLocaleString('en-US')} · ` +
          `${this.#failed} failed · ${elapsed.toFixed(0)}s · ${rate.toFixed(0)}/s\n`,
      )
    } else if (this.#lastLoggedPct < 100) {
      this.#maybeLog(true)
    }
    process.stdout.write('\n')
  }

  #pct(): number {
    if (this.#total === 0) return 100
    return Math.min(100, Math.floor((100 * this.#completed) / this.#total))
  }

  #maybeLog(force: boolean): void {
    if (this.#total === 0 || this.#batchMode) return
    const now = performance.now()
    const pct = this.#pct()
    const elapsed = (now - this.#start) / 1000
    const sinceLog = (now - this.#lastLogAt) / 1000
    const pctStep = pct - this.#lastLoggedPct

    const timeDue = CI_PROGRESS && sinceLog >= 30
    const pctDue = pctStep >= 5 || (CI_PROGRESS && pctStep >= 2)
    const first = this.#completed === 1

    if (!force && !first && !timeDue && !pctDue) return

    this.#lastLogAt = now
    this.#lastLoggedPct = pct
    const rate = this.#completed / Math.max(elapsed, 0.001)
    process.stdout.write(
      `[consensus] ${this.#completed.toLocaleString('en-US')}/${this.#total.toLocaleString('en-US')} (${pct}%) · ` +
        `${this.#failed} failed · ${elapsed.toFixed(0)}s · ${rate.toFixed(0)}/s\n`,
    )
  }
}
