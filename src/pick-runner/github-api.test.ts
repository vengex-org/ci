import { describe, expect, test } from "bun:test"
import { failureOf } from "../lib/failure-of"
import { actionsMinutesUsed, isRunnerIdle } from "./github-api"

function api(status: number, body: unknown) {
  const urls: string[] = []
  return {
    urls,
    api: {
      token: "secret-token",
      fetch: (url: string) => {
        urls.push(url)
        return Promise.resolve(new Response(JSON.stringify(body), { status }))
      },
    },
  }
}

const runner = (name: string, status: string, busy: boolean) => ({ name, status, busy })

describe("actionsMinutesUsed", () => {
  test("sums the minute items of the month and leaves storage out", async () => {
    const { api: fake, urls } = api(200, {
      usageItems: [
        { sku: "actions_linux", grossQuantity: 10.5, unitType: "minutes" },
        { sku: "actions_linux_arm", grossQuantity: 4, unitType: "minutes" },
        { sku: "actions_storage", grossQuantity: 300, unitType: "gigabyte-hours" },
      ],
    })

    expect(await actionsMinutesUsed("acme", { year: 2026, month: 12 }, fake)).toBe(14.5)
    expect(urls).toEqual([
      "https://api.github.com/organizations/acme/settings/billing/usage/summary?year=2026&month=12&product=actions",
    ])
  })

  test("fails on an error status without the token in the message", async () => {
    const { api: fake } = api(403, { message: "forbidden" })

    const message = await failureOf(actionsMinutesUsed("acme", { year: 2026, month: 12 }, fake))

    expect(message).toContain("403")
    expect(message).not.toContain("secret-token")
  })
})

describe("isRunnerIdle", () => {
  test.each([
    { name: "online and not busy", runners: [runner("gaming-pc", "online", false)], idle: true },
    { name: "busy", runners: [runner("gaming-pc", "online", true)], idle: false },
    { name: "offline", runners: [runner("gaming-pc", "offline", false)], idle: false },
    { name: "another runner is idle", runners: [runner("other", "online", false)], idle: false },
  ])("$name", async ({ runners, idle }) => {
    const { api: fake } = api(200, { total_count: runners.length, runners })

    expect(await isRunnerIdle("acme", "gaming-pc", fake)).toBe(idle)
  })

  test("fails when the list is longer than one page", async () => {
    const { api: fake } = api(200, { total_count: 101, runners: [] })

    expect(await failureOf(isRunnerIdle("acme", "gaming-pc", fake))).toContain("101 runners")
  })
})
