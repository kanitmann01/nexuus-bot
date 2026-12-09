import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import * as ast from 'typescript/unstable/ast'
import { API, SymbolFlags } from 'typescript/unstable/sync'

const mode = process.argv[2] ?? '--check'
if (!['--check', '--write'].includes(mode) || process.argv.length > 3) {
  throw new Error('Usage: check-docstrings.mts [--check|--write]')
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return /^(?:migrations?|generated|__generated__)$/.test(entry.name) ? [] : files(path)
    }
    if (
      !/\.tsx?$/.test(entry.name) ||
      /(?:\.test|\.spec|\.gen|\.generated|\.d)\.tsx?$/.test(entry.name)
    )
      return []
    const text = readFileSync(path, 'utf8')
    return /(?:@generated|DO NOT EDIT|automatically generated)/i.test(text.slice(0, 1000))
      ? []
      : [path]
  })
}

const root = process.cwd()
const paths = files(join(root, 'src')).sort()
const api = new API({ cwd: root })
const gaps = new Set<string>()
try {
  const snapshot = api.updateSnapshot({ openFiles: paths })
  for (const path of paths) {
    const project = snapshot.getDefaultProjectForFile(path)
    if (!project) throw new Error(`No TypeScript project for ${path}`)
    const { checker, program } = project
    const source = program.getSourceFile(path)
    if (!source) throw new Error(`Cannot read ${path}`)
    const module = checker.getSymbolAtLocation(source)
    if (!module) continue
    for (const exported of checker.getExportsOfModule(module)) {
      const symbol =
        exported.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
      for (const handle of symbol.declarations) {
        if (handle.path !== source.path) continue
        const declaration = handle.resolve()
        if (!declaration) throw new Error(`Cannot resolve export in ${path}`)
        let isFunction = ast.isFunctionDeclaration(declaration) && !!declaration.body
        if (ast.isVariableDeclaration(declaration)) {
          isFunction =
            !!declaration.initializer &&
            (ast.isArrowFunction(declaration.initializer) ||
              ast.isFunctionExpression(declaration.initializer))
        }
        if (ast.isExportAssignment(declaration)) {
          isFunction =
            ast.isArrowFunction(declaration.expression) ||
            ast.isFunctionExpression(declaration.expression)
        }
        if (
          isFunction &&
          !symbol.getDocumentationComment(checker).trim() &&
          !symbol.getJsDocTags(checker).length
        ) {
          gaps.add(`${relative(root, path).split('\\').join('/')}:${exported.name}`)
        }
      }
    }
  }
  snapshot.dispose()
} finally {
  api.close()
}
const output = [...gaps].sort().join('\n') + (gaps.size ? '\n' : '')
const baselinePath = join(root, 'docs/docstring-baseline.txt')
if (mode === '--write') {
  writeFileSync(baselinePath, output)
  console.log(`Wrote ${gaps.size} docstring gaps to docs/docstring-baseline.txt`)
} else {
  const baseline = existsSync(baselinePath) ? readFileSync(baselinePath, 'utf8') : ''
  const lines = new Set(baseline.split('\n').filter(Boolean))
  const missing = [...gaps].filter((gap) => !lines.has(gap)).sort()
  const stale = [...lines].filter((line) => !gaps.has(line)).sort()
  if (baseline !== output) {
    for (const gap of missing) console.error(`New undocumented export: ${gap}`)
    for (const line of stale) console.error(`Stale baseline: ${line}`)
    if (!missing.length && !stale.length)
      console.error('Docstring baseline ordering or formatting is stale')
    process.exitCode = 1
  } else console.log(`Docstring baseline matches ${gaps.size} gaps`)
}
