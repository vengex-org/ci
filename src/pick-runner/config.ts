import { z } from "zod"

// Starting guesses (owner, 2026-12-01): the Free plan's 2000 included minutes, and 60 left unspent so
// a job that starts hosted just before the limit does not push the org into paid minutes.
const DEFAULT_FREE_MINUTES = 2000
const DEFAULT_RESERVE_MINUTES = 60

export type MinutesConfig = { freeMinutes: number; reserveMinutes: number }

/** `failure` names the bad value; an empty text means the default. */
export function resolveMinutes(raw: {
  free: string
  reserve: string
}): MinutesConfig | { failure: string } {
  const free = parseMinutes("ACTIONS_FREE_MINUTES", raw.free, DEFAULT_FREE_MINUTES)
  if (typeof free === "object") return free
  const reserve = parseMinutes("ACTIONS_RESERVE_MINUTES", raw.reserve, DEFAULT_RESERVE_MINUTES)
  if (typeof reserve === "object") return reserve
  if (reserve >= free) {
    return {
      failure: `ACTIONS_RESERVE_MINUTES (${reserve}) must be below ACTIONS_FREE_MINUTES (${free})`,
    }
  }
  return { freeMinutes: free, reserveMinutes: reserve }
}

function parseMinutes(name: string, text: string, fallback: number): number | { failure: string } {
  if (text === "") return fallback
  const parsed = z.coerce.number().int().nonnegative().safeParse(text)
  return parsed.success
    ? parsed.data
    : { failure: `${name} must be a non-negative integer, got "${text}"` }
}
