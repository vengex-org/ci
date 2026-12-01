export type PickRunnerInput = {
  /** False when the caller passed no token; the GitHub API cannot be read then. */
  tokenSet: boolean
  freeMinutes: number
  reserveMinutes: number
}

export type PickRunnerDeps = {
  /** True when the self-hosted runner is online and runs no job. */
  selfHostedIdle: () => Promise<boolean>
  /** Hosted minutes the organization used this month. */
  minutesUsed: () => Promise<number>
}

/** `failure` is set when hosted was chosen only because the GitHub API could not be read. */
export type RunnerDecision = {
  selfHosted: boolean
  reason: string
  failure?: string
}

/**
 * Picks the self-hosted runner when it is idle, else GitHub-hosted runners while free minutes are
 * left, else the self-hosted runner again (its jobs queue until it is online).
 */
export async function pickRunner(
  input: PickRunnerInput,
  deps: PickRunnerDeps,
): Promise<RunnerDecision> {
  if (!input.tokenSet) return hostedAfterFailure("RUNNER_PICKER_TOKEN is not set")
  try {
    if (await deps.selfHostedIdle()) {
      return { selfHosted: true, reason: "the self-hosted runner is online and idle" }
    }
    const used = await deps.minutesUsed()
    const limit = input.freeMinutes - input.reserveMinutes
    if (used < limit) {
      return {
        selfHosted: false,
        reason: `${used} of ${limit} hosted minutes used this month, the self-hosted runner is not idle`,
      }
    }
    return {
      selfHosted: true,
      reason: `${used} of ${limit} hosted minutes used this month, so the job waits for the self-hosted runner`,
    }
  } catch (error) {
    return hostedAfterFailure(error instanceof Error ? error.message : String(error))
  }
}

function hostedAfterFailure(failure: string): RunnerDecision {
  return { selfHosted: false, reason: "the GitHub API could not be read", failure }
}
