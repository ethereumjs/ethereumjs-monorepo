import { existsSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..')
const SNIPPET_PKG = join(REPO_ROOT, 'config', 'code-snippet', 'package.json')

export async function loadShiki(): Promise<{
  createHighlighter: (options: {
    themes: string[]
    langs: string[]
  }) => Promise<{
    codeToHtml: (code: string, options: { lang: string; theme: string }) => string
  }>
}> {
  const snippetRoot = join(REPO_ROOT, 'config', 'code-snippet')
  const shikiEntry = join(snippetRoot, 'node_modules', 'shiki')
  if (!existsSync(shikiEntry)) {
    throw new Error(
      'Snippet highlighter is not installed. Run `npm run snippet:setup` once, then retry this command.',
    )
  }

  const shikiUrl = import.meta.resolve('shiki', pathToFileURL(SNIPPET_PKG).href)
  return (await import(shikiUrl)) as Awaited<ReturnType<typeof loadShiki>>
}
