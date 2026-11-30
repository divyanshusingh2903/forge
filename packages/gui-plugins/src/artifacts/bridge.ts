import type { ArtifactDataDocument } from "@opencode/client/promise"
import { Option, Schema } from "effect"

export const ARTIFACT_DATA_CHANNEL = "forge.artifact.data"

export const MAX_DOCUMENT_BYTES = 64 * 1024

const KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u

const encoder = new TextEncoder()

const RequestHeader = Schema.Struct({
  channel: Schema.Literal(ARTIFACT_DATA_CHANNEL),
  kind: Schema.Literal("request"),
  requestID: Schema.String,
})

const RequestPayload = Schema.Struct({
  channel: Schema.Literal(ARTIFACT_DATA_CHANNEL),
  kind: Schema.Literal("request"),
  requestID: Schema.String,
  artifactID: Schema.String,
  op: Schema.Literals(["list", "get", "set", "update", "delete"]),
  collection: Schema.String,
  docID: Schema.optional(Schema.String),
  value: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
})

const decodeHeader = Schema.decodeUnknownOption(RequestHeader)

const decodePayload = Schema.decodeUnknownOption(RequestPayload)

export type ArtifactDataResult =
  | readonly ArtifactDataDocument[]
  | ArtifactDataDocument
  | null
  | { readonly deleted: boolean }

export type ArtifactDataOutboundMessage =
  | {
      readonly channel: typeof ARTIFACT_DATA_CHANNEL
      readonly kind: "response"
      readonly requestID: string
      readonly ok: true
      readonly data: ArtifactDataResult
    }
  | {
      readonly channel: typeof ARTIFACT_DATA_CHANNEL
      readonly kind: "response"
      readonly requestID: string
      readonly ok: false
      readonly error: string
    }
  | {
      readonly channel: typeof ARTIFACT_DATA_CHANNEL
      readonly kind: "event"
      readonly event: ArtifactDataChangeEvent
    }

export type MessageTarget = {
  postMessage(message: ArtifactDataOutboundMessage, targetOrigin: string): void
}

export type ArtifactDataValue = ArtifactDataDocument["value"]

export type ArtifactDataBridgeApi = {
  readonly list: (collection: string) => Promise<readonly ArtifactDataDocument[]>
  readonly get: (collection: string, docID: string) => Promise<ArtifactDataDocument | null>
  readonly set: (collection: string, docID: string, value: ArtifactDataValue) => Promise<ArtifactDataDocument>
  readonly update: (collection: string, docID: string, value: ArtifactDataValue) => Promise<ArtifactDataDocument>
  readonly delete: (collection: string, docID: string) => Promise<{ readonly deleted: boolean }>
}

export type ArtifactDataChangeEvent = {
  readonly collection: string
  readonly docID: string
  readonly action: "set" | "update" | "delete"
  readonly document?: ArtifactDataDocument
}

/**
 * Validates one incoming `postMessage` from an artifact's iframe and forwards allowed store calls to the server API.
 * Rejects messages from any other window, mismatched artifact IDs, malformed payloads, or oversized documents.
 */
export function handleArtifactDataMessage(input: {
  readonly source: unknown
  readonly data: unknown
  readonly expectedWindow: MessageTarget | null | undefined
  readonly artifactID: string
  readonly api: ArtifactDataBridgeApi
}): Promise<void> | undefined {
  if (!input.expectedWindow || input.source !== input.expectedWindow) return undefined
  const header = Option.getOrUndefined(decodeHeader(input.data))

  if (!header) return undefined

  const reply = (
    payload: { readonly ok: true; readonly data: ArtifactDataResult } | { readonly ok: false; readonly error: string },
  ) =>
    input.expectedWindow?.postMessage(
      {
        channel: ARTIFACT_DATA_CHANNEL,
        kind: "response",
        requestID: header.requestID,
        ...payload,
      },
      "*",
    )

  if (!header.requestID.trim() || header.requestID.length > 128) {
    reply({ ok: false, error: "Invalid request ID" })

    return undefined
  }

  const parsed = Option.getOrUndefined(decodePayload(input.data))

  if (!parsed) {
    reply({ ok: false, error: "Malformed artifact data request" })

    return undefined
  }

  if (parsed.artifactID !== input.artifactID) {
    reply({ ok: false, error: "Artifact ID mismatch" })

    return undefined
  }

  if (!KEY_PATTERN.test(parsed.collection)) {
    reply({ ok: false, error: "Invalid collection name" })

    return undefined
  }

  if (parsed.op !== "list" && (!parsed.docID || !KEY_PATTERN.test(parsed.docID))) {
    reply({ ok: false, error: "Invalid document ID" })

    return undefined
  }

  let payloadValue: ArtifactDataValue | undefined

  if (parsed.op === "set" || parsed.op === "update") {
    if (!parsed.value) {
      reply({ ok: false, error: "Document value must be a JSON object" })

      return undefined
    }

    const serialized = JSON.stringify(parsed.value)
    const bytes = encoder.encode(serialized).byteLength

    if (bytes > MAX_DOCUMENT_BYTES) {
      reply({ ok: false, error: `Document exceeds the 64 KB limit (${Math.ceil(bytes / 1024)} KB)` })

      return undefined
    }

    // SAFETY: `parsed.value` was decoded by `Schema.Record(Schema.String, Schema.Json)` and serialized cleanly.
    payloadValue = JSON.parse(serialized) as ArtifactDataValue
  }

  const execute = (): Promise<ArtifactDataResult> => {
    if (parsed.op === "list") return input.api.list(parsed.collection)

    if (parsed.op === "get") return input.api.get(parsed.collection, parsed.docID!)

    if (parsed.op === "set") return input.api.set(parsed.collection, parsed.docID!, payloadValue!)

    if (parsed.op === "update") return input.api.update(parsed.collection, parsed.docID!, payloadValue!)

    return input.api.delete(parsed.collection, parsed.docID!)
  }

  return execute().then(
    (data) => reply({ ok: true, data }),
    (cause: unknown) => reply({ ok: false, error: cause instanceof Error ? cause.message : String(cause) }),
  )
}

/** Pushes a live `artifact.data.changed` update from the server into the open artifact iframe. */
export function forwardArtifactDataChange(
  targetWindow: MessageTarget | null | undefined,
  event: ArtifactDataChangeEvent,
) {
  targetWindow?.postMessage(
    {
      channel: ARTIFACT_DATA_CHANNEL,
      kind: "event",
      event,
    },
    "*",
  )
}
