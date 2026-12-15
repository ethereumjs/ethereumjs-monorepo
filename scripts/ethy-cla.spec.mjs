import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  CLA_VERSION,
  COMMENT_MARKER,
  SIGN_PHRASE,
  collectRequiredContributors,
  findMissingSignatures,
  isRecheckComment,
  isSigningComment,
  recordSignature,
  renderClaComment,
  runEthyClaCheck,
  touchesEthy,
} from './ethy-cla.mjs'

describe('ethy-cla', () => {
  it('detects PRs touching packages/ethy/ including renames', () => {
    assert.equal(touchesEthy([{ filename: 'packages/vm/src/vm.ts' }]), false)
    assert.equal(touchesEthy([{ filename: 'packages/ethy/src/cli/main.ts' }]), true)
    assert.equal(
      touchesEthy([
        { filename: 'packages/util/src/foo.ts', previous_filename: 'packages/ethy/src/foo.ts' },
      ]),
      true,
    )
  })

  it('matches exact signing phrase case-insensitively and ignores quoted lines', () => {
    assert.equal(isSigningComment(SIGN_PHRASE), true)
    assert.equal(isSigningComment(`  ${SIGN_PHRASE.toLowerCase()}.  `), true)
    assert.equal(isSigningComment(`Thanks!\n${SIGN_PHRASE}\n`), true)
    assert.equal(isSigningComment(`> ${SIGN_PHRASE}`), false)
    assert.equal(isSigningComment('I read the CLA but do not agree'), false)
    assert.equal(isRecheckComment('recheck cla'), true)
    assert.equal(isRecheckComment('> recheck cla'), false)
  })

  it('exempts copyright holder, bots, and merge commits while catching unlinked authors', () => {
    const { contributors, unlinkedAuthors } = collectRequiredContributors({
      prAuthor: { id: 101, login: 'alice', type: 'User' },
      commits: [
        { sha: '1111111', parents: [{}], author: { id: 931137, login: 'holgerd77', type: 'User' } },
        { sha: '2222222', parents: [{}], author: { id: 102, login: 'bob', type: 'User' } },
        { sha: '3333333', parents: [{}, {}], author: { id: 999, login: 'merger', type: 'User' } },
        { sha: '4444444', parents: [{}], author: { id: 500, login: 'dependabot[bot]', type: 'Bot' } },
        {
          sha: '5555555abcdef',
          parents: [{}],
          author: null,
          commit: { author: { name: 'Ghost', email: 'ghost@example.com' } },
        },
      ],
    })

    assert.deepEqual(contributors, [
      { id: 101, login: 'alice' },
      { id: 102, login: 'bob' },
    ])
    assert.deepEqual(unlinkedAuthors, [
      { sha: '5555555', name: 'Ghost', email: 'ghost@example.com' },
    ])
  })

  it('records signatures without duplicates and matches by stable user id across renames', () => {
    const initial = { signedContributors: [] }
    const first = recordSignature(initial, {
      id: 101,
      login: 'alice-old',
      claVersion: CLA_VERSION,
      pullRequestNo: 4500,
      commentId: 9001,
      signedAt: '2026-12-14T12:00:00Z',
    })
    assert.equal(first.changed, true)
    assert.equal(first.ledger.signedContributors.length, 1)

    const dup = recordSignature(first.ledger, {
      id: 101,
      login: 'alice-new',
      claVersion: CLA_VERSION,
      pullRequestNo: 4501,
      commentId: 9002,
      signedAt: '2026-12-14T13:00:00Z',
    })
    assert.equal(dup.changed, false)

    const { missing, signed } = findMissingSignatures({
      contributors: [
        { id: 101, login: 'alice-new' },
        { id: 102, login: 'bob' },
      ],
      ledger: first.ledger,
    })
    assert.deepEqual(signed, [{ id: 101, login: 'alice-new' }])
    assert.deepEqual(missing, [{ id: 102, login: 'bob' }])
  })

  it('renders pending and signed sticky comments with marker and CLA link', () => {
    const pending = renderClaComment({
      missing: [{ id: 102, login: 'bob' }],
      signed: [],
      unlinkedAuthors: [],
      repoFullName: 'ethereumjs/ethereumjs-monorepo',
      defaultBranch: 'master',
    })
    assert.match(pending, new RegExp(COMMENT_MARKER))
    assert.match(pending, /@bob/)
    assert.match(pending, new RegExp(SIGN_PHRASE))
    assert.match(pending, /packages\/ethy\/CLA\.md/)

    const cleared = renderClaComment({
      missing: [],
      signed: [{ id: 102, login: 'bob' }],
      unlinkedAuthors: [],
      repoFullName: 'ethereumjs/ethereumjs-monorepo',
      defaultBranch: 'master',
    })
    assert.match(cleared, /Ethy CLA — Signed/)
    assert.match(cleared, /@bob/)
  })

  it('runEthyClaCheck blocks unsigned PR, records signature on comment, and clears status', async () => {
    const files = [{ filename: 'packages/ethy/src/cli/main.ts' }]
    const commits = [
      { sha: 'abc1234', parents: [{}], author: { id: 777, login: 'extdev', type: 'User' } },
    ]
    const comments = []
    const statuses = []
    let storedContent
    let branchCreated = false

    const github = {
      paginate: async (fn) => fn(),
      rest: {
        pulls: {
          get: async () => ({
            data: {
              number: 4510,
              head: { sha: 'deadbeef' },
              user: { id: 777, login: 'extdev', type: 'User' },
            },
          }),
          listFiles: async () => files,
          listCommits: async () => commits,
        },
        issues: {
          listComments: async () => comments,
          createComment: async ({ body }) => {
            comments.push({ id: comments.length + 1, body })
          },
          updateComment: async ({ comment_id, body }) => {
            const c = comments.find((item) => item.id === comment_id)
            if (c) c.body = body
          },
        },
        repos: {
          getContent: async () => {
            if (!storedContent) {
              const err = new Error('Not Found')
              err.status = 404
              throw err
            }
            return {
              data: {
                sha: 'file-sha-1',
                content: Buffer.from(storedContent, 'utf8').toString('base64'),
              },
            }
          },
          createOrUpdateFileContents: async ({ content }) => {
            storedContent = Buffer.from(content, 'base64').toString('utf8')
          },
          createCommitStatus: async (params) => {
            statuses.push(params)
          },
        },
        git: {
          getRef: async () => {
            if (!branchCreated) {
              const err = new Error('Not Found')
              err.status = 404
              throw err
            }
            return { data: { object: { sha: 'commit-1' } } }
          },
          createBlob: async ({ content }) => {
            storedContent = content
            return { data: { sha: 'blob-1' } }
          },
          createTree: async () => ({ data: { sha: 'tree-1' } }),
          createCommit: async () => ({ data: { sha: 'commit-1' } }),
          createRef: async () => {
            branchCreated = true
          },
        },
      },
    }

    const warnings = []
    const core = {
      info: () => {},
      warning: (msg) => warnings.push(msg),
    }

    // 1. PR opened without signature -> posts sticky comment + sets failure status
    await runEthyClaCheck({
      github,
      core,
      context: {
        eventName: 'pull_request_target',
        repo: { owner: 'ethereumjs', repo: 'ethereumjs-monorepo' },
        payload: {
          repository: { default_branch: 'master' },
          pull_request: { number: 4510 },
        },
      },
    })
    assert.equal(comments.length, 1)
    assert.match(comments[0].body, /@extdev/)
    assert.equal(statuses.at(-1)?.state, 'failure')
    assert.equal(warnings.length, 1)

    // 2. Contributor posts signing comment -> creates branch, updates comment, clears status
    await runEthyClaCheck({
      github,
      core,
      context: {
        eventName: 'issue_comment',
        repo: { owner: 'ethereumjs', repo: 'ethereumjs-monorepo' },
        payload: {
          repository: { default_branch: 'master' },
          issue: { number: 4510, pull_request: {} },
          comment: {
            id: 555,
            body: SIGN_PHRASE,
            created_at: '2026-12-14T12:30:00Z',
            user: { id: 777, login: 'extdev', type: 'User' },
          },
        },
      },
    })
    assert.equal(branchCreated, true)
    assert.equal(comments.length, 1)
    assert.match(comments[0].body, /Ethy CLA — Signed/)
    assert.equal(statuses.at(-1)?.state, 'success')
    const parsed = JSON.parse(storedContent)
    assert.equal(parsed.signedContributors.length, 1)
    assert.equal(parsed.signedContributors[0].id, 777)
    assert.equal(parsed.signedContributors[0].login, 'extdev')
  })

  it('runEthyClaCheck auto-passes non-Ethy PRs with success status and zero comments', async () => {
    const comments = []
    const statuses = []
    const github = {
      paginate: async (fn) => fn(),
      rest: {
        pulls: {
          get: async () => ({
            data: {
              number: 4511,
              head: { sha: 'cafebabe' },
              user: { id: 888, login: 'otherdev', type: 'User' },
            },
          }),
          listFiles: async () => [{ filename: 'packages/vm/src/runBlock.ts' }],
        },
        issues: {
          listComments: async () => comments,
          createComment: async ({ body }) => comments.push({ id: 1, body }),
        },
        repos: {
          createCommitStatus: async (params) => statuses.push(params),
        },
      },
    }
    const core = { info: () => {}, warning: () => {} }

    await runEthyClaCheck({
      github,
      core,
      context: {
        eventName: 'pull_request_target',
        repo: { owner: 'ethereumjs', repo: 'ethereumjs-monorepo' },
        payload: {
          repository: { default_branch: 'master' },
          pull_request: { number: 4511 },
        },
      },
    })
    assert.equal(comments.length, 0)
    assert.equal(statuses.length, 1)
    assert.equal(statuses[0].context, 'Ethy CLA')
    assert.equal(statuses[0].state, 'success')
  })
})
