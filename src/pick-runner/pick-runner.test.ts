import { describe, expect, test } from "bun:test"
import { type PickRunnerInput, pickRunner } from "./pick-runner"

const INPUT: PickRunnerInput = { tokenSet: true, freeMinutes: 2000, reserveMinutes: 60 }

type Case = {
  name: string
  input?: Partial<PickRunnerInput>
  idle: boolean | Error
  used: number | Error
  selfHosted: boolean
  failure?: string
}

const cases: Case[] = [
  { name: "online and idle", idle: true, used: 10, selfHosted: true },
  { name: "not idle, minutes left", idle: false, used: 1939, selfHosted: false },
  { name: "not idle, minutes used up", idle: false, used: 1940, selfHosted: true },
  { name: "idle even when minutes are used up", idle: true, used: 5000, selfHosted: true },
  {
    name: "runner list fails",
    idle: new Error("GitHub API answered 403 for /orgs/o/actions/runners"),
    used: 0,
    selfHosted: false,
    failure: "GitHub API answered 403 for /orgs/o/actions/runners",
  },
  {
    name: "usage fails",
    idle: false,
    used: new Error("GitHub API answered 500 for /organizations/o/settings/billing/usage/summary"),
    selfHosted: false,
    failure: "GitHub API answered 500 for /organizations/o/settings/billing/usage/summary",
  },
  {
    name: "no token",
    input: { tokenSet: false },
    idle: true,
    used: 0,
    selfHosted: false,
    failure: "RUNNER_PICKER_TOKEN is not set",
  },
]

describe("pickRunner", () => {
  test.each(cases)("$name", async (row) => {
    const decision = await pickRunner(
      { ...INPUT, ...row.input },
      {
        selfHostedIdle: () =>
          row.idle instanceof Error ? Promise.reject(row.idle) : Promise.resolve(row.idle),
        minutesUsed: () =>
          row.used instanceof Error ? Promise.reject(row.used) : Promise.resolve(row.used),
      },
    )

    expect(decision.selfHosted).toBe(row.selfHosted)
    expect(decision.failure).toBe(row.failure)
  })
})
