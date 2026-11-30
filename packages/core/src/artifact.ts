export * as Artifact from "./artifact.js"

import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { lookup } from "mime-types"
import {
  Capability,
  Content,
  CreateInput,
  DataAction,
  DataDeleteResult,
  DataDocument,
  DataWriteInput,
  Event,
  ID,
  Info,
  Provider,
  ProviderID,
  UpdateInput,
  Version,
  VersionContent,
} from "@opencode/schema/artifact"
import type { Document, Entry } from "@opencode/schema/config"
import type { SessionID } from "@opencode/schema/session-id"
import { Global } from "@opencode/util/global"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Clock, Context, Effect, Layer, Option, Schema, Semaphore } from "effect"
import { Bus } from "./bus.js"
import { Config } from "./config.js"
import { KV } from "./kv.js"
import { Location } from "./location.js"
import { Mime } from "./mime.js"
import { Session } from "./session.js"
import { State } from "./state.js"

export {
  Capability,
  Content,
  CreateInput,
  DataAction,
  DataDeleteResult,
  DataDocument,
  DataWriteInput,
  Event,
  ID,
  Info,
  Provider,
  ProviderID,
  UpdateInput,
  Version,
  VersionContent,
}

export const LocalProviderID = ProviderID.make("local")
const ItemPrefix = "artifact:item:"
const DataPrefix = "artifact:data:"
/** Versions kept per artifact. Publishing past it drops the oldest; the latest is never dropped. */
export const MaxVersions = 50
/** Maximum total encoded byte size across all files in one artifact (5 MiB). */
export const MaxBytes = 5 * 1024 * 1024
/** Maximum encoded UTF-8 byte size for one JSON document in an artifact's data store (64 KiB). */
export const MaxDataDocumentBytes = 64 * 1024
/** Maximum number of documents stored in one collection of an artifact's data store. */
export const MaxDataDocumentsPerCollection = 500
/** Maximum number of collections in one artifact's data store. */
export const MaxDataCollections = 50
/** Maximum combined encoded UTF-8 bytes across all data documents of one artifact (1 MiB). */
export const MaxDataTotalBytes = 1024 * 1024

export interface ProviderCreateInput {
  readonly id: ID
  readonly title: string
  readonly entry: string
  readonly files: Readonly<Record<string, Uint8Array>>
  readonly sessionID?: SessionID
}

export interface ProviderUpdateInput {
  readonly title: string
  readonly entry: string
  readonly files: Readonly<Record<string, Uint8Array>>
  readonly sessionID?: SessionID
}

export interface ProviderResult {
  readonly url?: string
}

export interface ProviderImplementation {
  readonly id: ProviderID
  readonly name: string
  readonly capabilities: readonly Capability[]
  readonly prompt: string
  readonly create: (input: ProviderCreateInput) => Effect.Effect<ProviderResult, unknown>
  readonly read: (id: ID) => Effect.Effect<Readonly<Record<string, Uint8Array>>, unknown>
  readonly update: (id: ID, input: ProviderUpdateInput) => Effect.Effect<ProviderResult, unknown>
  readonly delete: (id: ID) => Effect.Effect<void, unknown>
}

export interface LocalFile {
  readonly bytes: Uint8Array
  readonly mime: string
}

export interface ProviderPrompts {
  readonly defaultProvider: {
    readonly id: ProviderID
    readonly name: string
    readonly capabilities: readonly Capability[]
    readonly prompt: string
  }
  readonly others: readonly {
    readonly id: ProviderID
    readonly name: string
    readonly capabilities: readonly Capability[]
  }[]
}

export class DisabledError extends Schema.TaggedError<DisabledError>()("Artifact.DisabledError", {}) {
  override get message() {
    return "Artifacts are turned off by experimental.artifacts: false in config"
  }
}

/**
 * Forge turns artifacts on unless the highest-priority document that names `experimental.artifacts` sets it to false.
 * A document whose `experimental` block leaves the flag out does not override a lower one.
 */
export function enabledIn(entries: readonly Entry[]) {
  return (
    entries.findLast(
      (entry): entry is Document => entry.type === "document" && entry.info.experimental?.artifacts !== undefined,
    )?.info.experimental?.artifacts !== false
  )
}

export class NotFoundError extends Schema.TaggedError<NotFoundError>()("Artifact.NotFoundError", {
  artifactID: ID,
}) {
  override get message() {
    return `Artifact not found: ${this.artifactID}`
  }
}

export class VersionNotFoundError extends Schema.TaggedError<VersionNotFoundError>()(
  "Artifact.VersionNotFoundError",
  {
    artifactID: ID,
    version: Schema.Finite,
  },
) {
  override get message() {
    return `Artifact version not found: ${this.artifactID} version ${this.version}`
  }
}

export class FileMissingError extends Schema.TaggedError<FileMissingError>()("Artifact.FileMissingError", {
  artifactID: ID,
  path: Schema.String,
}) {
  override get message() {
    return `Artifact file not found: ${this.path}`
  }
}

export class ProviderNotFoundError extends Schema.TaggedError<ProviderNotFoundError>()(
  "Artifact.ProviderNotFoundError",
  {
    providerID: ProviderID,
  },
) {
  override get message() {
    return `Artifact provider not found: ${this.providerID}`
  }
}

export class InvalidError extends Schema.TaggedError<InvalidError>()("Artifact.InvalidError", {
  reason: Schema.String,
  field: Schema.optional(Schema.String),
}) {
  override get message() {
    return this.reason
  }
}

export class ProviderError extends Schema.TaggedError<ProviderError>()("Artifact.ProviderError", {
  providerID: ProviderID,
  cause: Schema.Defect(),
}) {
  override get message() {
    return this.cause instanceof Error && this.cause.message
      ? `Artifact provider ${this.providerID} failed: ${this.cause.message}`
      : `Artifact provider ${this.providerID} failed`
  }
}

export type Error =
  | DisabledError
  | NotFoundError
  | VersionNotFoundError
  | FileMissingError
  | ProviderNotFoundError
  | InvalidError
  | ProviderError
  | Session.NotFoundError

export type Editor = {
  add: (provider: ProviderImplementation) => void
  remove: (id: ProviderID) => void
  default: {
    get: () => ProviderID | undefined
    set: (providerID: ProviderID | undefined) => void
  }
}

type Data = {
  readonly providers: Map<ProviderID, ProviderImplementation>
  selection?: ProviderID
}

export interface Interface extends State.Transformable<Editor> {
  readonly enabled: () => Effect.Effect<boolean>
  readonly providers: () => Effect.Effect<readonly Provider[], DisabledError>
  readonly prompts: () => Effect.Effect<ProviderPrompts>
  readonly list: (filter?: {
    readonly sessionID?: SessionID
    readonly provider?: ProviderID
  }) => Effect.Effect<readonly Info[], DisabledError | Session.NotFoundError>
  readonly create: (input: CreateInput) => Effect.Effect<Info, Error>
  readonly get: (id: ID) => Effect.Effect<Content, DisabledError | NotFoundError | ProviderNotFoundError | ProviderError>
  readonly info: (id: ID) => Effect.Effect<Info, DisabledError | NotFoundError>
  readonly update: (id: ID, input: UpdateInput) => Effect.Effect<Info, Error>
  readonly remove: (id: ID) => Effect.Effect<void, DisabledError | NotFoundError | ProviderError>
  /** The artifact's retained versions, newest first. */
  readonly versions: (id: ID) => Effect.Effect<readonly Version[], DisabledError | NotFoundError>
  readonly version: (
    id: ID,
    version: number,
  ) => Effect.Effect<VersionContent, DisabledError | NotFoundError | VersionNotFoundError>
  /** Publishes an earlier version's files again as a new version. History is never rewritten. */
  readonly restore: (
    id: ID,
    version: number,
    sessionID?: SessionID,
  ) => Effect.Effect<Info, Error>
  /** Reads a file of the latest version, or of `version` when given, from the local provider. */
  readonly readLocalFile: (
    id: ID,
    subpath?: string,
    version?: number,
  ) => Effect.Effect<LocalFile, DisabledError | NotFoundError | VersionNotFoundError | FileMissingError | InvalidError>
  /** Per-artifact JSON document store shared between the sandboxed page and the agent. */
  readonly data: {
    readonly list: (
      id: ID,
      collection: string,
    ) => Effect.Effect<readonly DataDocument[], DisabledError | NotFoundError | InvalidError>
    readonly get: (
      id: ID,
      collection: string,
      docID: string,
    ) => Effect.Effect<DataDocument | null, DisabledError | NotFoundError | InvalidError>
    readonly set: (
      id: ID,
      collection: string,
      docID: string,
      value: Readonly<Record<string, typeof Schema.Json.Type>>,
    ) => Effect.Effect<DataDocument, DisabledError | NotFoundError | InvalidError>
    readonly update: (
      id: ID,
      collection: string,
      docID: string,
      patch: Readonly<Record<string, typeof Schema.Json.Type>>,
    ) => Effect.Effect<DataDocument, DisabledError | NotFoundError | InvalidError>
    readonly delete: (
      id: ID,
      collection: string,
      docID: string,
    ) => Effect.Effect<DataDeleteResult, DisabledError | NotFoundError | InvalidError>
  }
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Artifact") {}

const StoredRecord = Schema.Struct({
  // Records written before versions existed have no version: they are version 1, with no retained history.
  info: Schema.Struct({
    ...Info.fields,
    version: Info.fields.version.pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
  }),
  directory: Schema.String,
  projectID: Schema.String,
})
type StoredRecord = typeof StoredRecord.Type

const decodeStoredRecord = Schema.decodeUnknownOption(StoredRecord)
const encodeStoredRecord = Schema.encodeSync(StoredRecord)
const decodeDataDocument = Schema.decodeUnknownOption(DataDocument)
const encodeDataDocument = Schema.encodeSync(DataDocument)
const VersionJson = Schema.fromJsonString(Version)
const decodeVersionJson = Schema.decodeUnknownOption(VersionJson)
const encodeVersionJson = Schema.encodeSync(VersionJson)
const encoder = new TextEncoder()
const DATA_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u

/** Resolves the stored directory of an artifact for HTTP routes without an explicit location query. */
export const locate = (kv: KV.Interface, id: ID) =>
  kv.get(ItemPrefix + id).pipe(
    Effect.map((stored) => {
      if (stored === undefined) return undefined
      const decoded = decodeStoredRecord(stored)
      return Option.isSome(decoded) ? decoded.value.directory : undefined
    }),
  )

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const config = yield* Config.Service
    const global = yield* Global.Service
    const kv = yield* KV.Service
    const location = yield* Location.Service
    const sessions = yield* Session.Service

    const rootDir = path.join(global.data, "artifacts")
    const itemDir = (id: ID) => path.join(rootDir, id)
    // Versions are kept by the service, not the provider, so every provider gets a history. Each version directory
    // holds `version.json` and the version's files under `files/`.
    const historyDir = (id: ID) => path.join(global.data, "artifact-versions", id)
    const versionDir = (id: ID, version: number) => path.join(historyDir(id), String(version))

    const writeVersion = (id: ID, version: Version, files: Readonly<Record<string, Uint8Array>>) =>
      replaceDirectoryFiles(versionDir(id, version.version), {
        "version.json": encoder.encode(encodeVersionJson(version)),
        ...Object.fromEntries(Object.entries(files).map(([filePath, bytes]) => [`files/${filePath}`, bytes])),
      }).pipe(
        Effect.andThen(pruneVersions(id, version.version)),
        Effect.orDie,
      )

    const pruneVersions = (id: ID, latest: number) =>
      Effect.promise(async () => {
        const stale = (await retainedVersionNumbers(historyDir(id))).filter((item) => item <= latest - MaxVersions)
        await Promise.all(stale.map((item) => fs.rm(versionDir(id, item), { recursive: true, force: true })))
      })

    const readVersionInfo = (id: ID, version: number) =>
      Effect.promise(() =>
        fs.readFile(path.join(versionDir(id, version), "version.json"), "utf8").catch(() => undefined),
      ).pipe(
        Effect.flatMap((text) => {
          const decoded = text === undefined ? Option.none() : decodeVersionJson(text)
          return Option.isSome(decoded)
            ? Effect.succeed(decoded.value)
            : Effect.fail(new VersionNotFoundError({ artifactID: id, version }))
        }),
      )

    const localProvider: ProviderImplementation = {
      id: LocalProviderID,
      name: "Local",
      capabilities: ["static"],
      prompt:
        "Artifacts are served as HTML by this OpenCode server. Only people who can reach this server can open them.",
      create: (input) =>
        replaceDirectoryFiles(itemDir(input.id), input.files).pipe(
          Effect.as({ url: `/api/experimental/artifacts/${encodeURIComponent(input.id)}/view/` }),
        ),
      read: (id) => readDirectoryFiles(itemDir(id)),
      update: (id, input) =>
        replaceDirectoryFiles(itemDir(id), input.files).pipe(
          Effect.as({ url: `/api/experimental/artifacts/${encodeURIComponent(id)}/view/` }),
        ),
      delete: (id) => Effect.promise(() => fs.rm(itemDir(id), { recursive: true, force: true })),
    }

    const snapshotProviders = (data: Data) =>
      Array.from(data.providers.values(), (provider) => ({
        id: provider.id,
        name: provider.name,
        capabilities: provider.capabilities,
        selection: data.selection,
      })).toSorted((a, b) => a.id.localeCompare(b.id))

    const state = State.create<Data, Editor>({
      initial: () => ({
        providers: new Map([[LocalProviderID, localProvider]]),
      }),
      editor: (draft) => ({
        add: (provider) => {
          draft.providers.set(provider.id, provider)
        },
        remove: (id) => {
          if (id === LocalProviderID) return
          draft.providers.delete(id)
          if (draft.selection === id) draft.selection = undefined
        },
        default: {
          get: () => draft.selection,
          set: (providerID) => {
            draft.selection = providerID
          },
        },
      }),
      notify: State.changes(snapshotProviders, () => bus.publish(Event.Updated, {}).pipe(Effect.asVoid)),
    })

    const isEnabled = Effect.fn("Artifact.enabled")(function* () {
      return enabledIn(yield* config.entries())
    })

    const requireEnabled = () =>
      isEnabled().pipe(Effect.flatMap((on) => (on ? Effect.void : Effect.fail(new DisabledError()))))

    const activeDefaultID = () => {
      const data = state.get()
      return data.selection && data.providers.has(data.selection) ? data.selection : LocalProviderID
    }

    const resolveProvider = (requested?: ProviderID) => {
      const data = state.get()
      const target = requested ?? activeDefaultID()
      const found = data.providers.get(target)
      return found ? Effect.succeed(found) : Effect.fail(new ProviderNotFoundError({ providerID: target }))
    }

    const checkSession = (sessionID?: SessionID) =>
      sessionID === undefined ? Effect.void : sessions.get(sessionID).pipe(Effect.asVoid)

    const dataLocks = new Map<ID, Semaphore.Semaphore>()
    const withDataLock = <A, E>(id: ID, effect: Effect.Effect<A, E>) => {
      const existing = dataLocks.get(id)
      const lock = existing ?? Semaphore.makeUnsafe(1)
      if (!existing) dataLocks.set(id, lock)
      return lock.withPermit(effect)
    }

    const requireArtifact = (id: ID) =>
      Effect.gen(function* () {
        yield* requireEnabled()
        const existing = yield* loadProjectRecord(kv, id, location.project.id)
        if (!existing) return yield* new NotFoundError({ artifactID: id })
        return existing
      })

    const service: Interface = Service.of({
      transform: state.transform,
      reload: state.reload,
      enabled: isEnabled,
      providers: Effect.fn("Artifact.providers")(function* () {
        yield* requireEnabled()
        const defaultID = activeDefaultID()
        return Array.from(state.get().providers.values(), (provider) =>
          Provider.make({
            id: provider.id,
            name: provider.name,
            capabilities: [...provider.capabilities],
            default: provider.id === defaultID,
          }),
        ).toSorted((a, b) => Number(b.default) - Number(a.default) || a.name.localeCompare(b.name))
      }),
      prompts: Effect.fn("Artifact.prompts")(function* () {
        const defaultID = activeDefaultID()
        const defaultProvider = state.get().providers.get(defaultID) ?? localProvider
        const others = Array.from(state.get().providers.values())
          .filter((item) => item.id !== defaultProvider.id)
          .toSorted((a, b) => a.name.localeCompare(b.name))
          .map((item) => ({ id: item.id, name: item.name, capabilities: item.capabilities }))
        return {
          defaultProvider: {
            id: defaultProvider.id,
            name: defaultProvider.name,
            capabilities: defaultProvider.capabilities,
            prompt: defaultProvider.prompt,
          },
          others,
        }
      }),
      list: Effect.fn("Artifact.list")(function* (filter) {
        yield* requireEnabled()
        if (filter?.sessionID !== undefined) yield* checkSession(filter.sessionID)
        const items = yield* scanProjectInfos(kv, location.project.id)
        return items
          .filter(
            (item) =>
              (filter?.sessionID === undefined || item.sessionID === filter.sessionID) &&
              (filter?.provider === undefined || item.provider === filter.provider),
          )
          .toSorted((a, b) => b.time.updated - a.time.updated || b.id.localeCompare(a.id))
      }),
      create: Effect.fn("Artifact.create")(function* (input) {
        yield* requireEnabled()
        yield* checkSession(input.sessionID)
        const title = input.title.trim()
        if (!title) return yield* new InvalidError({ reason: "Artifact title must not be empty", field: "title" })
        const files = yield* normalizeFiles(encodeStringFiles(input.files))
        const entry = yield* resolveEntry(files, input.entry)
        const provider = yield* resolveProvider(input.provider)
        const id = ID.create()
        const now = yield* Clock.currentTimeMillis
        yield* writeVersion(
          id,
          Version.make({
            version: 1,
            ...(input.sessionID === undefined ? {} : { sessionID: input.sessionID }),
            title,
            entry,
            time: { created: now },
          }),
          files,
        )
        const created = yield* provider
          .create({ id, title, entry, files, sessionID: input.sessionID })
          .pipe(Effect.mapError((cause) => new ProviderError({ providerID: provider.id, cause })))
        const info = Info.make({
          id,
          provider: provider.id,
          ...(input.sessionID === undefined ? {} : { sessionID: input.sessionID }),
          title,
          entry,
          url: created.url ?? `/api/experimental/artifacts/${encodeURIComponent(id)}/view/`,
          version: 1,
          time: { created: now, updated: now },
        })
        yield* kv.set(
          ItemPrefix + id,
          encodeStoredRecord({
            info,
            directory: location.directory,
            projectID: location.project.id,
          }),
        )
        yield* bus.publish(Event.ItemCreated, { artifact: info })
        return info
      }),
      info: Effect.fn("Artifact.info")(function* (id) {
        yield* requireEnabled()
        const existing = yield* loadProjectRecord(kv, id, location.project.id)
        if (!existing) return yield* new NotFoundError({ artifactID: id })
        return existing.info
      }),
      get: Effect.fn("Artifact.get")(function* (id) {
        yield* requireEnabled()
        const existing = yield* loadProjectRecord(kv, id, location.project.id)
        if (!existing) return yield* new NotFoundError({ artifactID: id })
        const provider = yield* resolveProvider(existing.info.provider)
        const raw = yield* provider
          .read(id)
          .pipe(Effect.mapError((cause) => new ProviderError({ providerID: provider.id, cause })))
        return Content.make({
          info: existing.info,
          files: decodeReadFiles(raw),
        })
      }),
      update: Effect.fn("Artifact.update")(function* (id, input) {
        yield* requireEnabled()
        yield* checkSession(input.sessionID)
        const existing = yield* loadProjectRecord(kv, id, location.project.id)
        if (!existing) return yield* new NotFoundError({ artifactID: id })
        const title = input.title === undefined ? existing.info.title : input.title.trim()
        if (!title) return yield* new InvalidError({ reason: "Artifact title must not be empty", field: "title" })
        const files = yield* normalizeFiles(encodeStringFiles(input.files))
        const entry = yield* resolveEntry(
          files,
          input.entry ?? (files[existing.info.entry] ? existing.info.entry : undefined),
        )
        const provider = yield* resolveProvider(existing.info.provider)
        const now = yield* Clock.currentTimeMillis
        const sessionID = input.sessionID ?? existing.info.sessionID
        const version = existing.info.version + 1
        yield* writeVersion(
          id,
          Version.make({
            version,
            ...(sessionID === undefined ? {} : { sessionID }),
            title,
            entry,
            time: { created: now },
          }),
          files,
        )
        const updated = yield* provider
          .update(id, { title, entry, files, sessionID })
          .pipe(Effect.mapError((cause) => new ProviderError({ providerID: provider.id, cause })))
        const info = Info.make({
          id,
          provider: existing.info.provider,
          ...(sessionID === undefined ? {} : { sessionID }),
          title,
          entry,
          url: updated.url ?? existing.info.url,
          version,
          time: { created: existing.info.time.created, updated: now },
        })
        yield* kv.set(
          ItemPrefix + id,
          encodeStoredRecord({
            info,
            directory: existing.directory,
            projectID: existing.projectID,
          }),
        )
        yield* bus.publish(Event.ItemUpdated, { artifact: info })
        return info
      }),
      remove: Effect.fn("Artifact.remove")(function* (id) {
        yield* requireEnabled()
        const existing = yield* loadProjectRecord(kv, id, location.project.id)
        if (!existing) return yield* new NotFoundError({ artifactID: id })
        const provider = state.get().providers.get(existing.info.provider)
        if (provider) {
          yield* provider
            .delete(id)
            .pipe(Effect.mapError((cause) => new ProviderError({ providerID: provider.id, cause })))
        }
        yield* kv.remove(ItemPrefix + id)
        yield* withDataLock(id, removeAllArtifactData(kv, id))
        dataLocks.delete(id)
        yield* Effect.promise(() => fs.rm(historyDir(id), { recursive: true, force: true }))
        yield* bus.publish(Event.ItemDeleted, {
          artifactID: id,
          ...(existing.info.sessionID === undefined ? {} : { sessionID: existing.info.sessionID }),
        })
      }),
      versions: Effect.fn("Artifact.versions")(function* (id) {
        yield* requireEnabled()
        const existing = yield* loadProjectRecord(kv, id, location.project.id)
        if (!existing) return yield* new NotFoundError({ artifactID: id })
        const numbers = yield* Effect.promise(() => retainedVersionNumbers(historyDir(id)))
        const found = yield* Effect.forEach(numbers, (item) => readVersionInfo(id, item).pipe(Effect.option))
        return found.flatMap((item) => (Option.isSome(item) ? [item.value] : [])).toSorted((a, b) => b.version - a.version)
      }),
      version: Effect.fn("Artifact.version")(function* (id, version) {
        yield* requireEnabled()
        const existing = yield* loadProjectRecord(kv, id, location.project.id)
        if (!existing) return yield* new NotFoundError({ artifactID: id })
        const info = yield* readVersionInfo(id, version)
        const files = yield* readDirectoryFiles(path.join(versionDir(id, version), "files"))
        return VersionContent.make({ version: info, files: decodeReadFiles(files) })
      }),
      restore: Effect.fn("Artifact.restore")(function* (id, version, sessionID) {
        yield* requireEnabled()
        const existing = yield* loadProjectRecord(kv, id, location.project.id)
        if (!existing) return yield* new NotFoundError({ artifactID: id })
        const info = yield* readVersionInfo(id, version)
        const files = yield* readDirectoryFiles(path.join(versionDir(id, version), "files"))
        return yield* service.update(id, {
          title: info.title,
          entry: info.entry,
          files: decodeReadFiles(files),
          sessionID,
        })
      }),
      readLocalFile: Effect.fn("Artifact.readLocalFile")(function* (id, subpath, version) {
        yield* requireEnabled()
        const existing = yield* loadProjectRecord(kv, id, location.project.id)
        if (!existing) return yield* new NotFoundError({ artifactID: id })
        if (existing.info.provider !== LocalProviderID) {
          return yield* new InvalidError({
            reason: `Artifact ${id} is hosted by provider "${existing.info.provider}", not the local server`,
            field: "artifactID",
          })
        }
        const pinned = version === undefined ? undefined : yield* readVersionInfo(id, version)
        const root = pinned === undefined ? itemDir(id) : path.join(versionDir(id, pinned.version), "files")
        const requested = subpath?.trim() ? yield* normalizePath(subpath) : (pinned?.entry ?? existing.info.entry)
        const target = path.join(root, ...requested.split("/"))
        const exists = yield* Effect.promise(() =>
          fs
            .stat(target)
            .then((stat) => stat.isFile())
            .catch(() => false),
        )
        if (!exists) return yield* new FileMissingError({ artifactID: id, path: requested })
        const bytes = yield* Effect.promise(() => fs.readFile(target).then((buf) => new Uint8Array(buf)))
        return { bytes, mime: detectFileMime(requested, bytes) }
      }),
      data: {
        list: Effect.fn("Artifact.data.list")(function* (id, collection) {
          yield* requireArtifact(id)
          const cleanCollection = yield* validateDataKey(collection, "collection")
          const docs = yield* scanDataDocuments(kv, `${DataPrefix}${id}:${cleanCollection}:`)
          return docs.toSorted((a, b) => a.time.created - b.time.created || a.id.localeCompare(b.id))
        }),
        get: Effect.fn("Artifact.data.get")(function* (id, collection, docID) {
          yield* requireArtifact(id)
          const cleanCollection = yield* validateDataKey(collection, "collection")
          const cleanDocID = yield* validateDataKey(docID, "docID")
          const stored = yield* kv.get(dataKey(id, cleanCollection, cleanDocID))
          if (stored === undefined) return null
          return Option.getOrNull(decodeDataDocument(stored))
        }),
        set: Effect.fn("Artifact.data.set")(function* (id, collection, docID, value) {
          const cleanCollection = yield* validateDataKey(collection, "collection")
          const cleanDocID = yield* validateDataKey(docID, "docID")
          const bytes = yield* checkDocumentSize(value)
          return yield* withDataLock(
            id,
            Effect.gen(function* () {
              const existingArtifact = yield* requireArtifact(id)
              const all = yield* scanDataDocuments(kv, `${DataPrefix}${id}:`)
              const existingDoc = all.find((item) => item.collection === cleanCollection && item.id === cleanDocID)
              const collections = new Set(all.map((item) => item.collection))
              if (!existingDoc && !collections.has(cleanCollection) && collections.size >= MaxDataCollections) {
                return yield* new InvalidError({
                  reason: `Artifact data store reached the ${MaxDataCollections} collection limit`,
                  field: "collection",
                })
              }
              const collectionCount = all.filter((item) => item.collection === cleanCollection).length
              if (!existingDoc && collectionCount >= MaxDataDocumentsPerCollection) {
                return yield* new InvalidError({
                  reason: `Collection "${cleanCollection}" reached the ${MaxDataDocumentsPerCollection} document limit`,
                  field: "collection",
                })
              }
              const existingTotal = all.reduce((sum, item) => sum + measureJsonBytes(item.value), 0)
              const previousBytes = existingDoc ? measureJsonBytes(existingDoc.value) : 0
              const nextTotal = existingTotal - previousBytes + bytes
              if (nextTotal > MaxDataTotalBytes) {
                return yield* new InvalidError({
                  reason: `Artifact data store exceeds the ${formatLimit(MaxDataTotalBytes)} total size limit (${formatSize(nextTotal)})`,
                  field: "value",
                })
              }
              const now = yield* Clock.currentTimeMillis
              const doc = DataDocument.make({
                id: cleanDocID,
                collection: cleanCollection,
                value: { ...value },
                time: { created: existingDoc?.time.created ?? now, updated: now },
              })
              yield* kv.set(dataKey(id, cleanCollection, cleanDocID), encodeDataDocument(doc))
              yield* bus.publish(Event.DataChanged, {
                artifactID: id,
                ...(existingArtifact.info.sessionID === undefined ? {} : { sessionID: existingArtifact.info.sessionID }),
                collection: cleanCollection,
                docID: cleanDocID,
                action: "set",
                document: doc,
              })
              return doc
            }),
          )
        }),
        update: Effect.fn("Artifact.data.update")(function* (id, collection, docID, patch) {
          const cleanCollection = yield* validateDataKey(collection, "collection")
          const cleanDocID = yield* validateDataKey(docID, "docID")
          return yield* withDataLock(
            id,
            Effect.gen(function* () {
              const existingArtifact = yield* requireArtifact(id)
              const all = yield* scanDataDocuments(kv, `${DataPrefix}${id}:`)
              const existingDoc = all.find((item) => item.collection === cleanCollection && item.id === cleanDocID)
              if (!existingDoc) {
                return yield* new InvalidError({
                  reason: `Artifact data document not found: ${cleanCollection}/${cleanDocID}`,
                  field: "docID",
                })
              }
              const merged = { ...existingDoc.value, ...patch }
              const bytes = yield* checkDocumentSize(merged)
              const existingTotal = all.reduce((sum, item) => sum + measureJsonBytes(item.value), 0)
              const nextTotal = existingTotal - measureJsonBytes(existingDoc.value) + bytes
              if (nextTotal > MaxDataTotalBytes) {
                return yield* new InvalidError({
                  reason: `Artifact data store exceeds the ${formatLimit(MaxDataTotalBytes)} total size limit (${formatSize(nextTotal)})`,
                  field: "value",
                })
              }
              const now = yield* Clock.currentTimeMillis
              const doc = DataDocument.make({
                id: cleanDocID,
                collection: cleanCollection,
                value: merged,
                time: { created: existingDoc.time.created, updated: now },
              })
              yield* kv.set(dataKey(id, cleanCollection, cleanDocID), encodeDataDocument(doc))
              yield* bus.publish(Event.DataChanged, {
                artifactID: id,
                ...(existingArtifact.info.sessionID === undefined ? {} : { sessionID: existingArtifact.info.sessionID }),
                collection: cleanCollection,
                docID: cleanDocID,
                action: "update",
                document: doc,
              })
              return doc
            }),
          )
        }),
        delete: Effect.fn("Artifact.data.delete")(function* (id, collection, docID) {
          const cleanCollection = yield* validateDataKey(collection, "collection")
          const cleanDocID = yield* validateDataKey(docID, "docID")
          return yield* withDataLock(
            id,
            Effect.gen(function* () {
              const existingArtifact = yield* requireArtifact(id)
              const key = dataKey(id, cleanCollection, cleanDocID)
              const existingDoc = yield* kv.get(key)
              if (existingDoc === undefined) return DataDeleteResult.make({ deleted: false })
              yield* kv.remove(key)
              yield* bus.publish(Event.DataChanged, {
                artifactID: id,
                ...(existingArtifact.info.sessionID === undefined ? {} : { sessionID: existingArtifact.info.sessionID }),
                collection: cleanCollection,
                docID: cleanDocID,
                action: "delete",
              })
              return DataDeleteResult.make({ deleted: true })
            }),
          )
        }),
      },
    })
    return service
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Bus.node, Config.node, Global.node, KV.node, Location.node, Session.node],
})

function encodeStringFiles(files: Readonly<Record<string, string>>) {
  return Object.fromEntries(Object.entries(files).map(([filePath, content]) => [filePath, encoder.encode(content)]))
}

function decodeReadFiles(files: Readonly<Record<string, Uint8Array>>) {
  const decoder = new TextDecoder()
  return Object.fromEntries(Object.entries(files).map(([filePath, bytes]) => [filePath, decoder.decode(bytes)]))
}

function detectFileMime(filePath: string, bytes: Uint8Array) {
  const byName = lookup(filePath)
  if (typeof byName === "string") {
    return byName.startsWith("text/") || byName === "application/javascript" || byName === "application/json"
      ? `${byName}; charset=utf-8`
      : byName
  }
  return Mime.detect(bytes)
}

function normalizePath(raw: string): Effect.Effect<string, InvalidError> {
  const trimmed = raw.replaceAll("\\", "/").replace(/^(?:\.\/)+/u, "").replace(/^\/+/u, "")
  if (!trimmed || trimmed.includes("\0")) {
    return Effect.fail(new InvalidError({ reason: `Invalid artifact file path: ${JSON.stringify(raw)}`, field: "files" }))
  }
  const segments = trimmed.split("/")
  if (segments.some((part) => !part || part === "." || part === "..")) {
    return Effect.fail(
      new InvalidError({ reason: `Artifact file path must stay relative: ${JSON.stringify(raw)}`, field: "files" }),
    )
  }
  return Effect.succeed(segments.join("/"))
}

function normalizeFiles(files: Readonly<Record<string, Uint8Array>>) {
  return Effect.gen(function* () {
    const entries = Object.entries(files)
    if (entries.length === 0) {
      return yield* new InvalidError({ reason: "Artifact must include at least one file", field: "files" })
    }
    const normalized = new Map<string, Uint8Array>()
    for (const [rawPath, content] of entries) {
      const clean = yield* normalizePath(rawPath)
      normalized.set(clean, content)
    }
    const totalBytes = Array.from(normalized.values()).reduce((sum, content) => sum + content.byteLength, 0)
    if (totalBytes > MaxBytes) {
      return yield* new InvalidError({
        reason: `Artifact exceeds the ${formatLimit(MaxBytes)} size limit (${formatSize(totalBytes)} across ${normalized.size} file${normalized.size === 1 ? "" : "s"}). Reduce file sizes, remove unneeded assets, or load external libraries from a pinned CDN.`,
        field: "files",
      })
    }
    return Object.fromEntries(normalized)
  })
}

function formatLimit(bytes: number) {
  const mib = bytes / (1024 * 1024)
  return `${Number.isInteger(mib) ? mib : mib.toFixed(2)} MB`
}

function formatSize(bytes: number) {
  const mib = Math.ceil((bytes / (1024 * 1024)) * 100) / 100
  return `${Number.isInteger(mib) ? mib : mib.toFixed(2)} MB`
}

function formatKiB(bytes: number) {
  const kib = Math.ceil((bytes / 1024) * 10) / 10
  return `${Number.isInteger(kib) ? kib : kib.toFixed(1)} KB`
}

function validateDataKey(raw: string, field: "collection" | "docID"): Effect.Effect<string, InvalidError> {
  const value = raw.trim()
  if (!DATA_KEY_PATTERN.test(value)) {
    return Effect.fail(
      new InvalidError({
        reason: `Invalid artifact data ${field}: ${JSON.stringify(raw)} (use 1-64 letters, digits, dots, hyphens, or underscores)`,
        field,
      }),
    )
  }
  return Effect.succeed(value)
}

function measureJsonBytes(value: Readonly<Record<string, typeof Schema.Json.Type>>) {
  return encoder.encode(JSON.stringify(value)).byteLength
}

function checkDocumentSize(value: Readonly<Record<string, typeof Schema.Json.Type>>) {
  const bytes = measureJsonBytes(value)
  if (bytes > MaxDataDocumentBytes) {
    return Effect.fail(
      new InvalidError({
        reason: `Artifact data document exceeds the ${formatKiB(MaxDataDocumentBytes)} limit (${formatKiB(bytes)})`,
        field: "value",
      }),
    )
  }
  return Effect.succeed(bytes)
}

function dataKey(id: ID, collection: string, docID: string) {
  return `${DataPrefix}${id}:${collection}:${docID}`
}

function scanDataDocuments(kv: KV.Interface, prefix: string) {
  return Effect.gen(function* () {
    const results: DataDocument[] = []
    let after: string | undefined
    while (true) {
      const page = yield* kv.scan({ prefix, after, limit: 500 })
      results.push(
        ...page.entries.flatMap((entry) => {
          const decoded = decodeDataDocument(entry.value)
          return Option.isSome(decoded) ? [decoded.value] : []
        }),
      )
      if (!page.next) return results
      after = page.next
    }
  })
}

function removeAllArtifactData(kv: KV.Interface, id: ID) {
  return Effect.gen(function* () {
    const prefix = `${DataPrefix}${id}:`
    let after: string | undefined
    while (true) {
      const page = yield* kv.scan({ prefix, after, limit: 500 })
      for (const entry of page.entries) {
        yield* kv.remove(entry.key)
      }
      if (!page.next) return
      after = page.next
    }
  })
}

function resolveEntry(files: Readonly<Record<string, Uint8Array>>, requested?: string) {
  if (requested !== undefined) {
    return normalizePath(requested).pipe(
      Effect.flatMap((clean) =>
        files[clean] !== undefined
          ? Effect.succeed(clean)
          : Effect.fail(new InvalidError({ reason: `Entry file not found in files: ${clean}`, field: "entry" })),
      ),
    )
  }
  if (files["index.html"] !== undefined) return Effect.succeed("index.html")
  if (files["index.md"] !== undefined) return Effect.succeed("index.md")
  const keys = Object.keys(files)
  if (keys.length === 1 && keys[0] !== undefined) return Effect.succeed(keys[0])
  return Effect.fail(
    new InvalidError({
      reason: 'Include "index.html" or "index.md", or specify "entry" when publishing multiple files',
      field: "entry",
    }),
  )
}

function loadProjectRecord(kv: KV.Interface, id: ID, projectID: string) {
  return kv.get(ItemPrefix + id).pipe(
    Effect.map((stored) => {
      if (stored === undefined) return undefined
      const decoded = Option.getOrUndefined(decodeStoredRecord(stored))
      return decoded?.projectID === projectID ? decoded : undefined
    }),
  )
}

function scanProjectInfos(kv: KV.Interface, projectID: string) {
  return Effect.gen(function* () {
    const results: Info[] = []
    let after: string | undefined
    while (true) {
      const page = yield* kv.scan({ prefix: ItemPrefix, after, limit: 500 })
      results.push(
        ...page.entries.flatMap((entry) => {
          const decoded = decodeStoredRecord(entry.value)
          return Option.isSome(decoded) && decoded.value.projectID === projectID ? [decoded.value.info] : []
        }),
      )
      if (!page.next) return results
      after = page.next
    }
  })
}

function replaceDirectoryFiles(baseDir: string, files: Readonly<Record<string, Uint8Array>>) {
  return Effect.tryPromise(async () => {
    const parent = path.dirname(baseDir)
    await fs.mkdir(parent, { recursive: true })
    const nonce = randomUUID()
    const staging = `${baseDir}.staging-${nonce}`
    const backup = `${baseDir}.backup-${nonce}`
    try {
      await fs.mkdir(staging, { recursive: true })
      await Promise.all(
        Object.entries(files).map(async ([rel, bytes]) => {
          const dest = path.join(staging, ...rel.split("/"))
          await fs.mkdir(path.dirname(dest), { recursive: true })
          await fs.writeFile(dest, bytes)
        }),
      )
      const hadExisting = await fs
        .stat(baseDir)
        .then(() => true)
        .catch(() => false)
      if (hadExisting) await fs.rename(baseDir, backup)
      try {
        await fs.rename(staging, baseDir)
      } catch (err) {
        if (hadExisting) await fs.rename(backup, baseDir).catch(() => undefined)
        throw err
      }
      if (hadExisting) await fs.rm(backup, { recursive: true, force: true }).catch(() => undefined)
    } catch (err) {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)
      throw err
    }
  })
}

/** The version numbers that still have a directory under an artifact's history directory, in no particular order. */
async function retainedVersionNumbers(dir: string) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries.flatMap((entry) => (entry.isDirectory() && /^[1-9]\d*$/u.test(entry.name) ? [Number(entry.name)] : []))
}

function readDirectoryFiles(baseDir: string) {
  return Effect.promise(async () => {
    const out: Record<string, Uint8Array> = {}
    const walk = async (current: string, prefix: string): Promise<void> => {
      const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => [])
      await Promise.all(
        entries.map(async (entry) => {
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name
          const full = path.join(current, entry.name)
          if (entry.isDirectory()) return walk(full, rel)
          if (entry.isFile()) out[rel] = new Uint8Array(await fs.readFile(full))
        }),
      )
    }
    await walk(baseDir, "")
    return out
  })
}
