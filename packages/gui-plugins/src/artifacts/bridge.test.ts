import { describe, expect, test } from "bun:test"
import {
  ARTIFACT_DATA_CHANNEL,
  MAX_DOCUMENT_BYTES,
  forwardArtifactDataChange,
  handleArtifactDataMessage,
  type ArtifactDataBridgeApi,
  type MessageTarget,
} from "./bridge"

function makeTarget() {
  const posted: unknown[] = []

  const target: MessageTarget = {
    postMessage(message) {
      posted.push(message)
    },
  }

  return { target, posted }
}

function makeApi() {
  const calls: string[] = []

  const api: ArtifactDataBridgeApi = {
    async list(collection) {
      calls.push(`list:${collection}`)

      return [{ id: "row_1", collection, value: { name: "Rent" }, time: { created: 1, updated: 1 } }]
    },
    async get(collection, docID) {
      calls.push(`get:${collection}/${docID}`)

      return { id: docID, collection, value: { name: "Rent" }, time: { created: 1, updated: 1 } }
    },
    async set(collection, docID, value) {
      calls.push(`set:${collection}/${docID}`)

      return { id: docID, collection, value, time: { created: 1, updated: 2 } }
    },
    async update(collection, docID, value) {
      calls.push(`update:${collection}/${docID}`)

      return { id: docID, collection, value, time: { created: 1, updated: 3 } }
    },
    async delete(collection, docID) {
      calls.push(`delete:${collection}/${docID}`)

      return { deleted: true }
    },
  }

  return { api, calls }
}

describe("artifact data postMessage bridge", () => {
  test("ignores messages from other windows and rejects cross-artifact, malformed, or oversized requests", async () => {
    const { target, posted } = makeTarget()
    const { target: other } = makeTarget()
    const { api, calls } = makeApi()

    // Message from another window is ignored silently.
    await handleArtifactDataMessage({
      source: other,
      data: { channel: ARTIFACT_DATA_CHANNEL, kind: "request", requestID: "r0", artifactID: "art_a", op: "list", collection: "entries" },
      expectedWindow: target,
      artifactID: "art_a",
      api,
    })
    expect(posted).toEqual([])
    expect(calls).toEqual([])

    // Cross-artifact request from this iframe is rejected without calling the API.
    await handleArtifactDataMessage({
      source: target,
      data: { channel: ARTIFACT_DATA_CHANNEL, kind: "request", requestID: "r1", artifactID: "art_b", op: "list", collection: "entries" },
      expectedWindow: target,
      artifactID: "art_a",
      api,
    })
    expect(posted.at(-1)).toEqual({
      channel: ARTIFACT_DATA_CHANNEL,
      kind: "response",
      requestID: "r1",
      ok: false,
      error: "Artifact ID mismatch",
    })

    // Malformed op / invalid collection / oversized value are rejected before hitting the API.
    await handleArtifactDataMessage({
      source: target,
      data: { channel: ARTIFACT_DATA_CHANNEL, kind: "request", requestID: "r2", artifactID: "art_a", op: "drop", collection: "entries" },
      expectedWindow: target,
      artifactID: "art_a",
      api,
    })
    expect(posted.at(-1)).toMatchObject({ requestID: "r2", ok: false, error: "Malformed artifact data request" })

    await handleArtifactDataMessage({
      source: target,
      data: { channel: ARTIFACT_DATA_CHANNEL, kind: "request", requestID: "r3", artifactID: "art_a", op: "list", collection: "../bad" },
      expectedWindow: target,
      artifactID: "art_a",
      api,
    })
    expect(posted.at(-1)).toMatchObject({ requestID: "r3", ok: false, error: "Invalid collection name" })

    await handleArtifactDataMessage({
      source: target,
      data: {
        channel: ARTIFACT_DATA_CHANNEL,
        kind: "request",
        requestID: "r4",
        artifactID: "art_a",
        op: "set",
        collection: "entries",
        docID: "big",
        value: { payload: "x".repeat(MAX_DOCUMENT_BYTES) },
      },
      expectedWindow: target,
      artifactID: "art_a",
      api,
    })
    expect(posted.at(-1)).toMatchObject({ requestID: "r4", ok: false })
    expect(calls).toEqual([])
  })

  test("forwards valid CRUD operations and pushes live server changes to the iframe", async () => {
    const { target, posted } = makeTarget()
    const { api, calls } = makeApi()

    await handleArtifactDataMessage({
      source: target,
      data: {
        channel: ARTIFACT_DATA_CHANNEL,
        kind: "request",
        requestID: "r_set",
        artifactID: "art_a",
        op: "set",
        collection: "entries",
        docID: "row_1",
        value: { label: "Coffee", amount: 5 },
      },
      expectedWindow: target,
      artifactID: "art_a",
      api,
    })
    expect(calls).toEqual(["set:entries/row_1"])
    expect(posted.at(-1)).toEqual({
      channel: ARTIFACT_DATA_CHANNEL,
      kind: "response",
      requestID: "r_set",
      ok: true,
      data: { id: "row_1", collection: "entries", value: { label: "Coffee", amount: 5 }, time: { created: 1, updated: 2 } },
    })

    forwardArtifactDataChange(target, {
      collection: "entries",
      docID: "row_2",
      action: "set",
      document: { id: "row_2", collection: "entries", value: { label: "Agent row" }, time: { created: 4, updated: 4 } },
    })
    expect(posted.at(-1)).toEqual({
      channel: ARTIFACT_DATA_CHANNEL,
      kind: "event",
      event: {
        collection: "entries",
        docID: "row_2",
        action: "set",
        document: { id: "row_2", collection: "entries", value: { label: "Agent row" }, time: { created: 4, updated: 4 } },
      },
    })
  })
})
