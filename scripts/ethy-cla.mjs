/**
 * Path-scoped Contributor License Agreement (CLA) check for `packages/ethy/`.
 *
 * Used by `.github/workflows/ethy-cla.yml` via `actions/github-script` (zero
 * third-party actions, zero untrusted fork checkout). Pure helpers are exported
 * for unit testing via `node --test scripts/ethy-cla.spec.mjs`.
 */

export const ETHY_PREFIX = 'packages/ethy/'
export const CLA_VERSION = '1.0'
export const CLA_PATH = 'packages/ethy/CLA.md'
export const SIGN_PHRASE = 'I have read the Ethy CLA and I hereby sign the CLA'
export const RECHECK_PHRASE = 'recheck cla'
export const SIGNATURES_BRANCH = 'ethy-cla-signatures'
export const SIGNATURES_FILE = 'signatures/ethy-cla.json'
export const STATUS_CONTEXT = 'Ethy CLA'
export const COMMENT_MARKER = '<!-- ethy-cla-bot -->'

/** Copyright holder of `@ethereumjs/ethy` (exempt from signing a CLA to self). */
export const DEFAULT_EXEMPT_USER_IDS = [931137]
export const DEFAULT_EXEMPT_LOGINS = ['holgerd77']

/**
 * Returns true if any PR file touches `packages/ethy/` (including renames into or out of it).
 * @param {Array<{ filename?: string, previous_filename?: string }>} files
 */
export function touchesEthy(files) {
  return files.some(
    (f) =>
      (typeof f.filename === 'string' && f.filename.startsWith(ETHY_PREFIX)) ||
      (typeof f.previous_filename === 'string' && f.previous_filename.startsWith(ETHY_PREFIX)),
  )
}

function normalizePhrase(text) {
  return text.trim().replace(/\.+$/, '').replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Returns true when a comment contains an unquoted line matching `SIGN_PHRASE`.
 * Quoted markdown lines (`> ...`) are ignored so quoting the bot instructions
 * cannot accidentally record a signature.
 * @param {string | null | undefined} body
 */
export function isSigningComment(body) {
  if (typeof body !== 'string') return false
  const expected = normalizePhrase(SIGN_PHRASE)
  for (const rawLine of body.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0 || trimmed.startsWith('>')) continue
    if (normalizePhrase(trimmed) === expected) return true
  }
  return false
}

/**
 * Returns true when a comment asks the bot to re-evaluate the CLA check.
 * @param {string | null | undefined} body
 */
export function isRecheckComment(body) {
  if (typeof body !== 'string') return false
  const expected = normalizePhrase(RECHECK_PHRASE)
  for (const rawLine of body.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0 || trimmed.startsWith('>')) continue
    if (normalizePhrase(trimmed) === expected) return true
  }
  return false
}

function isBotUser(user) {
  if (!user || typeof user.login !== 'string') return true
  return user.type === 'Bot' || user.login.endsWith('[bot]')
}

/**
 * Collects unique human GitHub contributors required to sign the Ethy CLA for a PR,
 * plus any non-merge commits whose git author is not linked to a GitHub account.
 *
 * @param {{
 *   prAuthor: { id: number, login: string, type?: string } | null | undefined,
 *   commits: Array<{
 *     sha?: string,
 *     parents?: unknown[],
 *     author?: { id: number, login: string, type?: string } | null,
 *     commit?: { author?: { name?: string, email?: string } },
 *   }>,
 *   exemptLogins?: string[],
 * }} params
 */
export function collectRequiredContributors({
  prAuthor,
  commits,
  exemptUserIds = DEFAULT_EXEMPT_USER_IDS,
  exemptLogins = DEFAULT_EXEMPT_LOGINS,
}) {
  const exemptIds = new Set(exemptUserIds)
  const exempt = new Set(exemptLogins.map((l) => l.toLowerCase()))
  const byId = new Map()
  const unlinkedAuthors = []
  const seenUnlinked = new Set()

  const addUser = (user) => {
    if (!user || isBotUser(user)) return
    if (exemptIds.has(user.id) || exempt.has(user.login.toLowerCase())) return
    if (!byId.has(user.id)) {
      byId.set(user.id, { id: user.id, login: user.login })
    }
  }

  addUser(prAuthor)

  for (const c of commits) {
    if (Array.isArray(c.parents) && c.parents.length > 1) continue
    if (c.author) {
      addUser(c.author)
    } else {
      const email = c.commit?.author?.email ?? 'unknown'
      const name = c.commit?.author?.name ?? 'unknown'
      const key = `${name} <${email}>`
      if (!seenUnlinked.has(key)) {
        seenUnlinked.add(key)
        unlinkedAuthors.push({
          sha: typeof c.sha === 'string' ? c.sha.slice(0, 7) : 'unknown',
          name,
          email,
        })
      }
    }
  }

  return {
    contributors: [...byId.values()],
    unlinkedAuthors,
  }
}

/**
 * Checks whether a contributor has signed the given CLA version in the ledger.
 * Matches by stable numeric GitHub user `id` first, then case-insensitive login.
 */
export function hasSigned(contributor, ledger, claVersion = CLA_VERSION) {
  const entries = Array.isArray(ledger?.signedContributors) ? ledger.signedContributors : []
  const targetLogin = contributor.login.toLowerCase()
  return entries.some((entry) => {
    if (entry.claVersion !== claVersion) return false
    if (typeof entry.id === 'number' && entry.id === contributor.id) return true
    if (typeof entry.login === 'string' && entry.login.toLowerCase() === targetLogin) return true
    return false
  })
}

export function findMissingSignatures({ contributors, ledger, claVersion = CLA_VERSION }) {
  const missing = []
  const signed = []
  for (const c of contributors) {
    if (hasSigned(c, ledger, claVersion)) {
      signed.push(c)
    } else {
      missing.push(c)
    }
  }
  return { missing, signed }
}

/**
 * Returns a new ledger with `entry` appended if this user has not already signed `entry.claVersion`.
 */
export function recordSignature(ledger, entry) {
  const existing = Array.isArray(ledger?.signedContributors) ? ledger.signedContributors : []
  if (hasSigned({ id: entry.id, login: entry.login }, { signedContributors: existing }, entry.claVersion)) {
    return { changed: false, ledger: { signedContributors: existing } }
  }
  return {
    changed: true,
    ledger: {
      signedContributors: [
        ...existing,
        {
          id: entry.id,
          login: entry.login,
          claVersion: entry.claVersion,
          pullRequestNo: entry.pullRequestNo,
          commentId: entry.commentId,
          signedAt: entry.signedAt,
        },
      ],
    },
  }
}

export function renderClaComment({
  missing,
  signed,
  unlinkedAuthors,
  repoFullName,
  defaultBranch,
  claVersion = CLA_VERSION,
}) {
  const claUrl = `https://github.com/${repoFullName}/blob/${defaultBranch}/${CLA_PATH}`

  if (missing.length === 0 && unlinkedAuthors.length === 0) {
    const names = signed.map((c) => `@${c.login}`).join(', ')
    const suffix = names.length > 0 ? ` (${names})` : ''
    return [
      COMMENT_MARKER,
      `### Ethy CLA — Signed`,
      '',
      `All contributors to \`packages/ethy/\` have signed the [\`@ethereumjs/ethy\` CLA (v${claVersion})](${claUrl})${suffix}. Thank you!`,
    ].join('\n')
  }

  const lines = [
    COMMENT_MARKER,
    `### Ethy CLA Required (\`packages/ethy/\`)`,
    '',
    `This pull request modifies files under \`packages/ethy/\`, which is dual-licensed under \`AGPL-3.0-only\` and commercial terms. Before merging, contributors to \`packages/ethy/\` must sign the [\`@ethereumjs/ethy\` CLA (v${claVersion})](${claUrl}).`,
    '',
    `*(Other \`@ethereumjs/*\` library packages remain \`MPL-2.0\`/\`MIT\` and do not require this CLA.)*`,
    '',
  ]

  if (missing.length > 0) {
    lines.push('**Pending signature:**')
    for (const c of missing) {
      lines.push(`- @${c.login}`)
    }
    lines.push('')
    lines.push('To sign, please read the CLA linked above and post a comment on this pull request with the exact line:')
    lines.push('')
    lines.push('```text')
    lines.push(SIGN_PHRASE)
    lines.push('```')
    lines.push('')
  }

  if (unlinkedAuthors.length > 0) {
    lines.push('**Unlinked commit author(s):**')
    for (const u of unlinkedAuthors) {
      lines.push(`- Commit \`${u.sha}\` (${u.name} \`<${u.email}>\`) is not linked to a GitHub account.`)
    }
    lines.push('')
    lines.push(
      `Please link that email to your GitHub account (or update commit authorship) and comment \`${RECHECK_PHRASE}\` to re-run this check.`,
    )
    lines.push('')
  }

  return lines.join('\n').trimEnd()
}

async function readLedger(github, owner, repo) {
  try {
    const { data } = await github.rest.repos.getContent({
      owner,
      repo,
      path: SIGNATURES_FILE,
      ref: SIGNATURES_BRANCH,
    })
    if (Array.isArray(data) || !('content' in data) || typeof data.content !== 'string') {
      return { ledger: { signedContributors: [] }, sha: undefined, branchExists: true }
    }
    const raw = Buffer.from(data.content, 'base64').toString('utf8')
    const parsed = JSON.parse(raw)
    return {
      ledger: {
        signedContributors: Array.isArray(parsed.signedContributors)
          ? parsed.signedContributors
          : [],
      },
      sha: data.sha,
      branchExists: true,
    }
  } catch (err) {
    if (err && typeof err === 'object' && 'status' in err && err.status === 404) {
      let branchExists = false
      try {
        await github.rest.git.getRef({ owner, repo, ref: `heads/${SIGNATURES_BRANCH}` })
        branchExists = true
      } catch {
        branchExists = false
      }
      return { ledger: { signedContributors: [] }, sha: undefined, branchExists }
    }
    throw err
  }
}

async function writeLedger({ github, owner, repo, ledger, sha, branchExists, signerLogin, prNumber }) {
  const content = `${JSON.stringify(ledger, null, 2)}\n`
  const message = `Record Ethy CLA v${CLA_VERSION} signature for @${signerLogin} (#${prNumber})`

  if (!branchExists) {
    const { data: blob } = await github.rest.git.createBlob({
      owner,
      repo,
      content,
      encoding: 'utf-8',
    })
    const { data: tree } = await github.rest.git.createTree({
      owner,
      repo,
      tree: [{ path: SIGNATURES_FILE, mode: '100644', type: 'blob', sha: blob.sha }],
    })
    const { data: commit } = await github.rest.git.createCommit({
      owner,
      repo,
      message,
      tree: tree.sha,
      parents: [],
    })
    await github.rest.git.createRef({
      owner,
      repo,
      ref: `refs/heads/${SIGNATURES_BRANCH}`,
      sha: commit.sha,
    })
    return
  }

  await github.rest.repos.createOrUpdateFileContents({
    owner,
    repo,
    branch: SIGNATURES_BRANCH,
    path: SIGNATURES_FILE,
    message,
    content: Buffer.from(content, 'utf8').toString('base64'),
    ...(sha !== undefined ? { sha } : {}),
  })
}

async function findStickyComment(github, owner, repo, prNumber) {
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: prNumber,
    per_page: 100,
  })
  return comments.find(
    (c) => typeof c.body === 'string' && c.body.includes(COMMENT_MARKER),
  )
}

async function upsertStickyComment(github, owner, repo, prNumber, existing, body) {
  if (existing) {
    if (existing.body === body) return
    await github.rest.issues.updateComment({
      owner,
      repo,
      comment_id: existing.id,
      body,
    })
    return
  }
  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: prNumber,
    body,
  })
}

async function setCommitStatus(github, owner, repo, sha, state, description, targetUrl) {
  await github.rest.repos.createCommitStatus({
    owner,
    repo,
    sha,
    state,
    context: STATUS_CONTEXT,
    description: description.slice(0, 140),
    target_url: targetUrl,
  })
}

/**
 * Main entrypoint called from `.github/workflows/ethy-cla.yml`.
 */
export async function runEthyClaCheck({ github, context, core }) {
  const { owner, repo } = context.repo
  const repoFullName = `${owner}/${repo}`
  const defaultBranch = context.payload.repository?.default_branch ?? 'master'
  const claUrl = `https://github.com/${repoFullName}/blob/${defaultBranch}/${CLA_PATH}`

  const isCommentEvent = context.eventName === 'issue_comment'
  const prNumber = isCommentEvent
    ? context.payload.issue?.number
    : context.payload.pull_request?.number

  if (typeof prNumber !== 'number') {
    core.info('No pull request number found; skipping.')
    return
  }

  if (isCommentEvent && !context.payload.issue?.pull_request) {
    core.info('Issue comment is not on a pull request; skipping.')
    return
  }

  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber })
  const files = await github.paginate(github.rest.pulls.listFiles, {
    owner,
    repo,
    pull_number: prNumber,
    per_page: 100,
  })

  if (!touchesEthy(files)) {
    const existing = await findStickyComment(github, owner, repo, prNumber)
    if (existing) {
      await upsertStickyComment(
        github,
        owner,
        repo,
        prNumber,
        existing,
        `${COMMENT_MARKER}\nThis pull request no longer modifies \`packages/ethy/\`; no Ethy CLA is required.`,
      )
    }
    await setCommitStatus(
      github,
      owner,
      repo,
      pr.head.sha,
      'success',
      'No changes under packages/ethy/',
      claUrl,
    )
    core.info(`PR #${prNumber} does not touch packages/ethy/; marked ${STATUS_CONTEXT} as success.`)
    return
  }

  let { ledger, sha, branchExists } = await readLedger(github, owner, repo)

  if (isCommentEvent) {
    const comment = context.payload.comment
    if (!comment || isBotUser(comment.user)) {
      core.info('Ignoring bot comment.')
      return
    }
    const wantsSign = isSigningComment(comment.body)
    const wantsRecheck = isRecheckComment(comment.body)
    if (!wantsSign && !wantsRecheck) {
      core.info('Comment is neither a CLA signature nor a recheck request; skipping.')
      return
    }
    if (wantsSign) {
      const entry = {
        id: comment.user.id,
        login: comment.user.login,
        claVersion: CLA_VERSION,
        pullRequestNo: prNumber,
        commentId: comment.id,
        signedAt: comment.created_at ?? new Date().toISOString(),
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        const next = recordSignature(ledger, entry)
        if (!next.changed) {
          core.info(`@${entry.login} already signed Ethy CLA v${CLA_VERSION}.`)
          break
        }
        try {
          await writeLedger({
            github,
            owner,
            repo,
            ledger: next.ledger,
            sha,
            branchExists,
            signerLogin: entry.login,
            prNumber,
          })
          ledger = next.ledger
          core.info(`Recorded Ethy CLA v${CLA_VERSION} signature for @${entry.login}.`)
          break
        } catch (err) {
          const status = err && typeof err === 'object' && 'status' in err ? err.status : 0
          if (attempt === 0 && (status === 409 || status === 422)) {
            ;({ ledger, sha, branchExists } = await readLedger(github, owner, repo))
            continue
          }
          throw err
        }
      }
    }
  }

  const commits = await github.paginate(github.rest.pulls.listCommits, {
    owner,
    repo,
    pull_number: prNumber,
    per_page: 100,
  })

  const { contributors, unlinkedAuthors } = collectRequiredContributors({
    prAuthor: pr.user,
    commits,
  })
  const { missing, signed } = findMissingSignatures({ contributors, ledger, claVersion: CLA_VERSION })

  const existing = await findStickyComment(github, owner, repo, prNumber)
  const allClear = missing.length === 0 && unlinkedAuthors.length === 0

  if (allClear) {
    if (existing) {
      const body = renderClaComment({
        missing,
        signed,
        unlinkedAuthors,
        repoFullName,
        defaultBranch,
      })
      await upsertStickyComment(github, owner, repo, prNumber, existing, body)
    }
    await setCommitStatus(
      github,
      owner,
      repo,
      pr.head.sha,
      'success',
      `Ethy CLA v${CLA_VERSION} signed`,
      claUrl,
    )
    core.info(`PR #${prNumber}: Ethy CLA satisfied.`)
    return
  }

  const body = renderClaComment({
    missing,
    signed,
    unlinkedAuthors,
    repoFullName,
    defaultBranch,
  })
  await upsertStickyComment(github, owner, repo, prNumber, existing, body)

  const reasons = []
  if (missing.length > 0) {
    reasons.push(`Waiting for CLA signature: ${missing.map((c) => `@${c.login}`).join(', ')}`)
  }
  if (unlinkedAuthors.length > 0) {
    reasons.push(`${unlinkedAuthors.length} commit(s) with unlinked GitHub author`)
  }
  const summary = reasons.join('; ')
  await setCommitStatus(github, owner, repo, pr.head.sha, 'failure', summary, claUrl)
  core.warning(summary)
}
