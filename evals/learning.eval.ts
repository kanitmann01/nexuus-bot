// Real-model learning evals. Not a PR gate: run with `pnpm eval`, which is
// excluded from the default Vitest config. Without an endpoint the test skips
// and the command stays documented; with one it runs every scenario once and
// fails when a scenario or a control does not hold.
import { expect, test } from 'vitest'
import { createModelClient } from '../src/main/model/model-client'
import { DEFAULT_MODEL_NAME } from '../src/main/model/model-settings'
import { evalFetch, gatewayHeaderName } from './gateway-fetch.ts'
import { runLearningSuite } from './suite.ts'

const evalTemperature = (): number => {
  const raw = process.env.NEXUUS_EVAL_TEMPERATURE?.trim()
  if (!raw) return 0
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 && value <= 2 ? value : 0
}

const config = {
  baseUrl: process.env.NEXUUS_EVAL_BASE_URL?.trim() ?? '',
  apiKey: process.env.NEXUUS_EVAL_API_KEY?.trim() ?? '',
  model: process.env.NEXUUS_EVAL_MODEL?.trim() || DEFAULT_MODEL_NAME,
  // Some reasoning endpoints reject temperature 0; the app default stays 0.
  temperature: evalTemperature(),
}
const configured = config.baseUrl !== '' && config.apiKey !== ''
const outFile = process.env.NEXUUS_EVAL_OUT ?? 'test-results/eval/learning-report.json'

test.skipIf(!configured)('real-model learning scenarios', async () => {
  const report = await runLearningSuite({
    outFile,
    configuration: {
      endpoint: config.baseUrl,
      model: config.model,
      temperature: config.temperature,
      ...(gatewayHeaderName() ? { gatewayHeader: gatewayHeaderName() } : {}),
    },
    makeProvider: (ledger) =>
      createModelClient({
        readConfig: () => config,
        fetch: evalFetch,
        timeoutMs: 60_000,
        ledger,
      }),
  })
  const mechanics = report.runs.filter((run) => run.kind === 'mechanics')
  const learning = report.runs.filter((run) => run.kind === 'learning')
  console.log(
    `mechanics ${mechanics.filter((run) => run.passed).length}/${mechanics.length}; ` +
      `learning ${learning.filter((run) => run.passed).length}/${learning.length}; ` +
      `controls ${report.controls.filter((run) => run.passed).length}/${report.controls.length}; ` +
      `report ${outFile}`,
  )
  expect(report.passed).toBe(true)
})
