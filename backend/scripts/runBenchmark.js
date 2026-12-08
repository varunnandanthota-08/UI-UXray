/**
 * Controlled Benchmark Execution CLI (Phase 3E)
 *
 * Defaults strictly to offline execution (--offline).
 * Live execution requires explicit --live and --budget=<N>.
 * Never calls Figma REST and never writes to MongoDB.
 */

const { runBenchmarkSuite } = require('../services/benchmarkHarness')
const { generateBenchmarkReport } = require('../services/benchmarkMetrics')
const geminiEvaluator = require('../services/geminiEvaluator')

function parseArgs(argv) {
  const args = { live: false, budget: 0, split: null, ids: [], repeat: 1, report: false }
  for (const token of argv) {
    if (token === '--live') args.live = true
    else if (token === '--report') args.report = true
    else if (token.startsWith('--budget=')) args.budget = Number(token.slice(9)) || 0
    else if (token.startsWith('--split=')) args.split = token.slice(8).trim() || null
    else if (token.startsWith('--repeat=')) args.repeat = Math.max(1, Number(token.slice(9)) || 1)
    else if (token.startsWith('--ids=')) {
      args.ids = token
        .slice(6)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    }
  }
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.live && args.budget <= 0) {
    console.error('Error: --live execution requires an explicit positive --budget=<N> request limit.')
    process.exit(1)
  }

  const suite = await runBenchmarkSuite({
    liveGemini: args.live,
    maxProviderRequests: args.budget,
    split: args.split,
    fixtureIds: args.ids,
    repeatRuns: args.repeat,
    geminiService: args.live ? geminiEvaluator : null,
  })

  if (args.report) {
    const report = generateBenchmarkReport({
      suiteResult: suite,
      records: suite.results,
      runGroups: suite.runGroups,
    })
    console.log(JSON.stringify(report.json, null, 2))
  } else {
    console.log(
      JSON.stringify(
        {
          offlineOnly: suite.offlineOnly,
          evaluatorFingerprint: suite.evaluatorFingerprint,
          promptContentHash: suite.promptContentHash,
          requestsMade: suite.requestsMade,
          budgetStopped: suite.budgetStopped,
          reconciliation: suite.reconciliation,
          executedCount: suite.executedCount,
        },
        null,
        2
      )
    )
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
