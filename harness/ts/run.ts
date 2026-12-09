import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCalendarTargets } from './calendar-targets.ts'
import { HarnessError } from './corpus.ts'
import { isUtcDate } from './known-diffs.ts'
import { formatReport, runHarness, targets } from './runner.ts'

/**
 * `pnpm harness:diff`: replay the shared corpus against the TypeScript port and
 * diff every outcome with its committed golden. Exits 1 on an unexpected diff,
 * an expired known-diff entry, a missing or orphan golden, or a malformed file.
 */

const harnessRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const USAGE = `usage: node harness/ts/run.ts [options]

  --corpus <dir>        corpus folder (default harness/corpus)
  --golden <dir>        golden folder (default harness/golden)
  --known-diffs <file>  accepted divergences (default harness/known-diffs.jsonl)
  --today <YYYY-MM-DD>  date used for known-diff expiry (default: today, UTC)
  --help                show this message`

interface Options {
  readonly corpusDir: string
  readonly goldenDir: string
  readonly knownDiffsPath: string
  readonly today: string | undefined
}

const parseArgs = (argv: readonly string[]): Options | 'help' => {
  let corpusDir = join(harnessRoot, 'corpus')
  let goldenDir = join(harnessRoot, 'golden')
  let knownDiffsPath = join(harnessRoot, 'known-diffs.jsonl')
  let today: string | undefined

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--help' || argument === '-h') {
      return 'help'
    }
    const value = argv[index + 1]
    if (value === undefined) {
      throw new HarnessError(`${argument ?? ''} needs a value`)
    }
    switch (argument) {
      case '--corpus':
        corpusDir = value
        break
      case '--golden':
        goldenDir = value
        break
      case '--known-diffs':
        knownDiffsPath = value
        break
      case '--today':
        if (!isUtcDate(value)) {
          throw new HarnessError(`--today must be a real YYYY-MM-DD date, got "${value}"`)
        }
        today = value
        break
      default:
        throw new HarnessError(`unknown option: ${argument ?? ''}`)
    }
    index += 1
  }

  return { corpusDir, goldenDir, knownDiffsPath, today }
}

const main = (argv: readonly string[]): number => {
  const options = parseArgs(argv)
  if (options === 'help') {
    console.log(USAGE)
    return 0
  }
  const report = runHarness({
    corpusDir: options.corpusDir,
    goldenDir: options.goldenDir,
    knownDiffsPath: options.knownDiffsPath,
    registry: { ...targets, ...createCalendarTargets() },
    ...(options.today === undefined ? {} : { today: options.today }),
  })
  console.log(formatReport(report))
  return report.ok ? 0 : 1
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  if (error instanceof HarnessError) {
    console.error(`harness: ${error.message}`)
    process.exitCode = 2
  } else {
    throw error
  }
}
