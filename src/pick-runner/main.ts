import * as core from "@actions/core"
import { z } from "zod"
import { fail } from "../lib/fail"
import { actionsMinutesUsed, isRunnerIdle } from "./github-api"
import { pickRunner } from "./pick-runner"

// Starting guesses (owner, 2026-12-01): the Free plan's 2000 included minutes, and 60 left unspent so
// a job that starts hosted just before the limit does not push the org into paid minutes.
const DEFAULT_FREE_MINUTES = 2000
const DEFAULT_RESERVE_MINUTES = 60

const minutesVar = (fallback: number) =>
  z.union([z.literal("").transform(() => fallback), z.coerce.number().int().nonnegative()])

const envSchema = z.object({
  GITHUB_REPOSITORY_OWNER: z.string().min(1),
  RUNNER_PICKER_TOKEN: z.string(),
  SELF_HOSTED_RUNNER: z.string().min(1),
  ACTIONS_FREE_MINUTES: minutesVar(DEFAULT_FREE_MINUTES),
  ACTIONS_RESERVE_MINUTES: minutesVar(DEFAULT_RESERVE_MINUTES),
})

try {
  const env = envSchema.parse(process.env)
  const api = { fetch, token: env.RUNNER_PICKER_TOKEN }
  const now = new Date()
  const decision = await pickRunner(
    {
      tokenSet: env.RUNNER_PICKER_TOKEN !== "",
      freeMinutes: env.ACTIONS_FREE_MINUTES,
      reserveMinutes: env.ACTIONS_RESERVE_MINUTES,
    },
    {
      selfHostedIdle: () => isRunnerIdle(env.GITHUB_REPOSITORY_OWNER, env.SELF_HOSTED_RUNNER, api),
      minutesUsed: () =>
        actionsMinutesUsed(
          env.GITHUB_REPOSITORY_OWNER,
          { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 },
          api,
        ),
    },
  )
  if (decision.failure !== undefined) {
    core.warning(`${decision.reason}, so GitHub-hosted runners are used: ${decision.failure}`)
  }
  const runner = decision.selfHosted ? env.SELF_HOSTED_RUNNER : ""
  core.setOutput("runner", runner)
  core.info(`runner: ${runner === "" ? "GitHub-hosted" : runner} (${decision.reason})`)
} catch (error) {
  fail(error)
}
