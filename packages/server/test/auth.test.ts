import { expect, test } from "bun:test"
import { ServerAuth } from "@opencode/server/auth"
import { Option, Redacted } from "effect"

test("accepts only the fixed opencode username", () => {
  const config = { password: Option.some("secret"), username: "opencode" }
  expect(ServerAuth.authorized({ username: "opencode", password: Redacted.make("secret") }, config)).toBe(true)
  expect(ServerAuth.authorized({ username: "custom", password: Redacted.make("secret") }, config)).toBe(false)
})

test("session tokens expire, resist tampering, and are revoked by changing the password", () => {
  const config = { password: Option.some("secret"), username: "opencode" }
  const now = Date.now()
  const token = ServerAuth.issueSession(config, now)
  if (!token) throw new Error("Expected a session token")
  expect(ServerAuth.verifySession(token, config, now)).toBe(true)
  expect(ServerAuth.authorized({ username: "opencode", password: Redacted.make(token) }, config)).toBe(true)
  expect(ServerAuth.verifySession(token, config, now + ServerAuth.SESSION_TTL_SECONDS * 1000)).toBe(false)
  expect(ServerAuth.verifySession(`${token}x`, config, now)).toBe(false)
  const parts = token.split(".")
  expect(ServerAuth.verifySession(`${Number(parts[0]) + 1}.${parts[1]}`, config, now)).toBe(false)
  expect(ServerAuth.verifySession(token, { ...config, password: Option.some("rotated") }, now)).toBe(false)
  expect(ServerAuth.issueSession({ ...config, password: Option.none() })).toBeUndefined()
})

test("artifact view tokens are scoped to one artifact, expire, resist tampering, and stay separate from sessions", () => {
  const config = { password: Option.some("secret"), username: "opencode" }
  const now = Date.now()
  const token = ServerAuth.issueArtifactView(config, "art_alpha", now)
  if (!token) throw new Error("Expected an artifact view token")
  expect(ServerAuth.verifyArtifactView(token, "art_alpha", config, now)).toBe(true)
  expect(ServerAuth.verifyArtifactView(token, "art_beta", config, now)).toBe(false)
  expect(ServerAuth.verifyArtifactView(token, "art_alpha", config, now + ServerAuth.ARTIFACT_VIEW_TTL_SECONDS * 1000)).toBe(false)
  expect(ServerAuth.verifyArtifactView(`${token}x`, "art_alpha", config, now)).toBe(false)
  const parts = token.split(".")
  expect(ServerAuth.verifyArtifactView(`${Number(parts[0]) + 1}.${parts[1]}`, "art_alpha", config, now)).toBe(false)
  expect(ServerAuth.verifyArtifactView(token, "art_alpha", { ...config, password: Option.some("rotated") }, now)).toBe(false)
  expect(ServerAuth.verifySession(token, config, now)).toBe(false)
  expect(ServerAuth.authorized({ username: "opencode", password: Redacted.make(token) }, config)).toBe(false)
  const sessionToken = ServerAuth.issueSession(config, now)
  if (!sessionToken) throw new Error("Expected a session token")
  expect(ServerAuth.verifyArtifactView(sessionToken, "art_alpha", config, now)).toBe(false)
  expect(ServerAuth.issueArtifactView({ ...config, password: Option.none() }, "art_alpha")).toBeUndefined()
})
