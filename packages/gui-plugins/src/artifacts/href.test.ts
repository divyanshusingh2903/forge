import { describe, expect, test } from "bun:test"
import { parseArtifactViewHref } from "./href"

describe("parseArtifactViewHref", () => {
  test("parses latest and versioned server-relative view paths", () => {
    expect(parseArtifactViewHref("/api/experimental/artifacts/art_123/view/")).toEqual({ id: "art_123" })
    expect(parseArtifactViewHref("/api/experimental/artifacts/art_123/view")).toEqual({ id: "art_123" })
    expect(parseArtifactViewHref("/api/experimental/artifacts/art_123/view/assets/app.js?v=2#section")).toEqual({
      id: "art_123",
    })
    expect(parseArtifactViewHref("/api/experimental/artifacts/art_123/versions/1/view/")).toEqual({
      id: "art_123",
      version: 1,
    })
    expect(parseArtifactViewHref("/api/experimental/artifacts/art_123/versions/12/view/index.html")).toEqual({
      id: "art_123",
      version: 12,
    })
  })

  test("accepts same-origin absolute URLs and rejects other origins or invalid paths", () => {
    const server = "http://127.0.0.1:4096"
    expect(parseArtifactViewHref("http://127.0.0.1:4096/api/experimental/artifacts/art_abc/view/", server)).toEqual({
      id: "art_abc",
    })
    expect(
      parseArtifactViewHref("http://127.0.0.1:4096/api/experimental/artifacts/art_abc/versions/3/view/", server),
    ).toEqual({
      id: "art_abc",
      version: 3,
    })
    expect(parseArtifactViewHref("https://example.com/api/experimental/artifacts/art_abc/view/", server)).toBeUndefined()
    expect(parseArtifactViewHref("/api/experimental/artifacts/not_artifact/view/")).toBeUndefined()
    expect(parseArtifactViewHref("/api/experimental/artifacts/art_123/versions/0/view/")).toBeUndefined()
    expect(parseArtifactViewHref("/api/experimental/artifacts/art_123/versions/abc/view/")).toBeUndefined()
    expect(parseArtifactViewHref("/api/experimental/artifacts/art_123/source")).toBeUndefined()
    expect(parseArtifactViewHref("//evil.example/api/experimental/artifacts/art_123/view/")).toBeUndefined()
  })
})
