import { describe, expect, test } from "bun:test"
import { failureOf } from "../lib/failure-of"
import { actionsMinutesUsed, isRunnerIdle } from "./github-api"

type Reply = { status: number; body: unknown }

function api(...replies: [Reply, ...Reply[]]) {
  const urls: string[] = []
  const warnings: string[] = []
  return {
    urls,
    warnings,
    api: {
      token: "secret-token",
      warn: (message: string) => warnings.push(message),
      fetch: (url: string) => {
        const reply = replies[Math.min(urls.length, replies.length - 1)] ?? replies[0]
        urls.push(url)
        return Promise.resolve(new Response(JSON.stringify(reply.body), { status: reply.status }))
      },
    },
  }
}

// Trimmed copy of the real summary response of an organization, plus a storage item.
const USAGE_SUMMARY = {
  timePeriod: { year: 2026, month: 12 },
  organization: "billhubs-org",
  product: "Actions",
  usageItems: [
    {
      product: "Actions",
      sku: "actions_linux",
      grossQuantity: 10.0,
      netQuantity: 0.0,
      unitType: "minutes",
    },
    {
      product: "Actions",
      sku: "actions_linux_arm",
      grossQuantity: 33.0,
      netQuantity: 0.0,
      unitType: "minutes",
    },
    {
      product: "Actions",
      sku: "actions_storage",
      grossQuantity: 300,
      netQuantity: 0.0,
      unitType: "gigabyte-hours",
    },
  ],
}

describe("actionsMinutesUsed", () => {
  test("sums the minute items of the month and leaves storage out", async () => {
    const { api: fake, urls } = api({ status: 200, body: USAGE_SUMMARY })

    expect(await actionsMinutesUsed("billhubs-org", { year: 2026, month: 12 }, fake)).toBe(43)
    expect(urls).toEqual([
      "https://api.github.com/organizations/billhubs-org/settings/billing/usage/summary?year=2026&month=12&product=actions",
    ])
  })

  test("reads the unit in any case", async () => {
    const { api: fake } = api({
      status: 200,
      body: { usageItems: [{ grossQuantity: 5, unitType: "Minutes" }] },
    })

    expect(await actionsMinutesUsed("acme", { year: 2026, month: 12 }, fake)).toBe(5)
  })

  test("fails on an error status without the token in the message", async () => {
    const { api: fake } = api({ status: 403, body: { message: "forbidden" } })

    const message = await failureOf(actionsMinutesUsed("acme", { year: 2026, month: 12 }, fake))

    expect(message).toContain("403")
    expect(message).not.toContain("secret-token")
  })
})

const runner = (name: string, status: string, busy: boolean, labels = [name]) => ({
  name,
  status,
  busy,
  labels: labels.map((label) => ({ name: label })),
})
const page = (runners: readonly unknown[], total = runners.length): Reply => ({
  status: 200,
  body: { total_count: total, runners },
})

describe("isRunnerIdle", () => {
  test.each([
    { name: "online and not busy", runners: [runner("gaming-pc", "online", false)], idle: true },
    { name: "busy", runners: [runner("gaming-pc", "online", true)], idle: false },
    { name: "offline", runners: [runner("gaming-pc", "offline", false)], idle: false },
    { name: "another runner is idle", runners: [runner("other", "online", false)], idle: false },
  ])("$name", async ({ runners, idle }) => {
    const { api: fake } = api(page(runners))

    expect(await isRunnerIdle("acme", "gaming-pc", fake)).toBe(idle)
  })

  test("warns and treats a runner without the label as not available", async () => {
    const { api: fake, warnings } = api(
      page([runner("gaming-pc", "online", false, ["self-hosted"])]),
    )

    expect(await isRunnerIdle("acme", "gaming-pc", fake)).toBe(false)
    expect(warnings).toEqual([
      "runner gaming-pc has no label gaming-pc, so jobs cannot be sent to it",
    ])
  })

  test("finds the runner on a later page", async () => {
    const full = Array.from({ length: 100 }, (_, index) => runner(`r${index}`, "online", true))
    const { api: fake, urls } = api(
      page(full, 101),
      page([runner("gaming-pc", "online", false)], 101),
    )

    expect(await isRunnerIdle("acme", "gaming-pc", fake)).toBe(true)
    expect(urls.map((url) => url.slice(url.indexOf("?")))).toEqual([
      "?per_page=100&page=1",
      "?per_page=100&page=2",
    ])
  })
})
