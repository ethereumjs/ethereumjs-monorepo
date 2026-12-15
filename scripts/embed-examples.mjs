#!/usr/bin/env node
/**
 * Syncs example files into markdown code blocks.
 *
 * A fenced code block whose first line is `// <path>` (path relative to the
 * markdown file, e.g. `// ./examples/foo.ts`) is rewritten to that comment, a
 * blank line, and the current content of the file.
 *
 * Usage:
 *   node scripts/embed-examples.mjs README.md [more.md ...]   rewrite in place
 *   node scripts/embed-examples.mjs --check packages/*\/README.md   exit 1 if any block is stale
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'

const check = process.argv.includes('--check')
const files = process.argv.slice(2).filter((a) => !a.startsWith('--'))
if (files.length === 0) {
  console.error('Usage: embed-examples.mjs [--check] <file.md> [...]')
  process.exit(2)
}

// ```lang\n// ./path.ext\n ...any content... \n```
const BLOCK = /^```([\w-]*)\n\/\/ (\S+\.\w+)\n[\s\S]*?^```$/gm

let stale = 0
let missing = 0
for (const file of files) {
  const before = readFileSync(file, 'utf8')
  const after = before.replace(BLOCK, (block, lang, path) => {
    const source = resolve(dirname(file), path)
    if (!existsSync(source)) {
      console.error(`${file}: embedded file not found: ${path}`)
      missing++
      return block
    }
    let content = readFileSync(source, 'utf8')
    if (!content.endsWith('\n')) content += '\n'
    return `\`\`\`${lang}\n// ${path}\n\n${content}\`\`\``
  })
  if (after === before) continue
  stale++
  if (check) {
    console.error(`${relative(process.cwd(), file)}: embedded examples are out of date`)
  } else {
    writeFileSync(file, after)
    console.log(`updated ${relative(process.cwd(), file)}`)
  }
}

if (missing > 0) process.exit(1)
if (check && stale > 0) {
  console.error('Run `npm run examples:build` (repo root or package) and commit the README changes.')
  process.exit(1)
}
