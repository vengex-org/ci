import { describe, expect, test } from "bun:test"
import { resolveMinutes } from "./config"

describe("resolveMinutes", () => {
  test.each([
    {
      name: "defaults for empty values",
      free: "",
      reserve: "",
      expected: { freeMinutes: 2000, reserveMinutes: 60 },
    },
    {
      name: "set values",
      free: "3000",
      reserve: "100",
      expected: { freeMinutes: 3000, reserveMinutes: 100 },
    },
    {
      name: "a fraction",
      free: "2000.5",
      reserve: "",
      expected: { failure: 'ACTIONS_FREE_MINUTES must be a non-negative integer, got "2000.5"' },
    },
    {
      name: "text",
      free: "",
      reserve: "abc",
      expected: { failure: 'ACTIONS_RESERVE_MINUTES must be a non-negative integer, got "abc"' },
    },
    {
      name: "a negative number",
      free: "-1",
      reserve: "",
      expected: { failure: 'ACTIONS_FREE_MINUTES must be a non-negative integer, got "-1"' },
    },
    {
      name: "reserve equal to free",
      free: "60",
      reserve: "",
      expected: { failure: "ACTIONS_RESERVE_MINUTES (60) must be below ACTIONS_FREE_MINUTES (60)" },
    },
  ])("$name", ({ free, reserve, expected }) => {
    expect(resolveMinutes({ free, reserve })).toEqual(expected)
  })
})
