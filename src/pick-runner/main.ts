import * as core from "@actions/core"
import { z } from "zod"
import { resolveMinutes } from "./config"
import { actionsMinutesUsed, isRunnerIdle } from "./github-api"
import { pickRunner } from "./pick-runner"

const envSchema = z.object({
  GITHUB_REPOSITORY_OWNER: z.string().min(1),
  RUNNER_PICKER_TOKEN: z.string(),
  SELF_HOSTED_RUNNER: z.string().min(1),
  ACTIONS_FREE_MINUTES: z.string(),
  ACTIONS_RESERVE_MINUTES: z.string(),
})

// A failed first job would skip every other job without a message, so this step never fails: any
// error leaves the output empty, which means GitHub-hosted runners.
try {
  const env = envSchema.parse(process.env)
  const minutes = resolveMinutes({
    free: env.ACTIONS_FREE_MINUTES,
    reserve: env.ACTIONS_RESERVE_MINUTES,
  })
  if ("failure" in minutes) {
    core.warning(`${minutes.failure}, so GitHub-hosted runners are used`)
    core.setOutput("runner", "")
  } else {
    const api = {
      fetch,
      token: env.RUNNER_PICKER_TOKEN,
      warn: (message: string) => core.warning(message),
    }
    const now = new Date()
    const decision = await pickRunner(
      { tokenSet: env.RUNNER_PICKER_TOKEN !== "", ...minutes },
      {
        selfHostedIdle: () =>
          isRunnerIdle(env.GITHUB_REPOSITORY_OWNER, env.SELF_HOSTED_RUNNER, api),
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
  }
} catch (error) {
  core.warning(
    `the runner could not be picked, so GitHub-hosted runners are used: ${error instanceof Error ? error.message : String(error)}`,
  )
  core.setOutput("runner", "")
}
