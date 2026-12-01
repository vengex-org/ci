import { z } from "zod"
import type { HttpFetch } from "../deploy/http-fetch"

const RUNNERS_PER_PAGE = 100

// A starting guess: 1000 runners is far above an org with one machine.
const MAX_RUNNER_PAGES = 10

// A starting guess: one small GET; the job's own timeout bounds the rest.
const REQUEST_TIMEOUT_MS = 15_000

const runnersSchema = z.object({
  total_count: z.number(),
  runners: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      busy: z.boolean(),
      labels: z.array(z.object({ name: z.string() })),
    }),
  ),
})

const usageSchema = z.object({
  usageItems: z.array(z.object({ grossQuantity: z.number(), unitType: z.string() })),
})

/** The token is sent as `Bearer <token>`; it never reaches a log or an error. */
export type GitHubApi = { fetch: HttpFetch; token: string; warn: (message: string) => void }

/**
 * `runs-on` matches the runner by label, so a runner of that name without the label cannot take the
 * jobs and counts as not available.
 */
export async function isRunnerIdle(
  org: string,
  runnerName: string,
  api: GitHubApi,
): Promise<boolean> {
  for (let page = 1; page <= MAX_RUNNER_PAGES; page++) {
    const { total_count, runners } = runnersSchema.parse(
      await getJson(`/orgs/${org}/actions/runners?per_page=${RUNNERS_PER_PAGE}&page=${page}`, api),
    )
    const runner = runners.find((candidate) => candidate.name === runnerName)
    if (runner !== undefined) {
      if (!runner.labels.some((label) => label.name === runnerName)) {
        api.warn(`runner ${runnerName} has no label ${runnerName}, so jobs cannot be sent to it`)
        return false
      }
      return runner.status === "online" && !runner.busy
    }
    if (page * RUNNERS_PER_PAGE >= total_count) return false
  }
  throw new Error(
    `runner ${runnerName} not found in the first ${MAX_RUNNER_PAGES} pages of runners`,
  )
}

/** `month` is 1-12. Storage and other non-minute items are left out of the sum; the summary endpoint writes the unit in lower case. */
export async function actionsMinutesUsed(
  org: string,
  period: { year: number; month: number },
  api: GitHubApi,
): Promise<number> {
  const { usageItems } = usageSchema.parse(
    await getJson(
      `/organizations/${org}/settings/billing/usage/summary?year=${period.year}&month=${period.month}&product=actions`,
      api,
    ),
  )
  return usageItems
    .filter((item) => item.unitType.toLowerCase() === "minutes")
    .reduce((sum, item) => sum + item.grossQuantity, 0)
}

async function getJson(path: string, api: GitHubApi): Promise<unknown> {
  const response = await api.fetch(`https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${api.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok)
    throw new Error(`GitHub API answered ${response.status} for ${path.split("?")[0]}`)
  return response.json()
}
