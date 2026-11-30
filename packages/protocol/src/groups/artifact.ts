import { Artifact } from "@opencode/schema/artifact"
import { Location } from "@opencode/schema/location"
import { PositiveInt } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiSchema, OpenApi } from "effect/http-api"
import {
  ArtifactNotFoundError,
  FileNotFoundError,
  ForbiddenError,
  InvalidRequestError,
  LocationNotFoundError,
  ProviderNotFoundError,
  ServiceUnavailableError,
  SessionNotFoundError,
  UnauthorizedError,
} from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

export const ARTIFACT_VIEW_TOKEN_PATH = "/api/experimental/artifacts/:artifactID/view/t/:token/*"
export const ARTIFACT_VIEW_VERSION_TOKEN_PATH =
  "/api/experimental/artifacts/:artifactID/versions/:version/view/t/:token/*"

const EXPERIMENTAL =
  "Experimental: needs experimental.artifacts in the Location's config and may change without notice."

const params = { artifactID: Artifact.ID }
const versionParams = {
  artifactID: Artifact.ID,
  version: Schema.NumberFromString.pipe(Schema.decodeTo(PositiveInt)),
}
const tokenParams = { artifactID: Artifact.ID, token: Schema.String }
const versionTokenParams = { ...versionParams, token: Schema.String }
const dataCollectionParams = { artifactID: Artifact.ID, collection: Schema.String }
const dataDocParams = { artifactID: Artifact.ID, collection: Schema.String, docID: Schema.String }

const ListQuery = Schema.Struct({
  ...LocationQuery.fields,
  sessionID: Schema.optional(Session.ID),
  provider: Schema.optional(Artifact.ProviderID),
})

const annotations = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.artifacts.${identifier}`,
    summary,
    description: `${description} ${EXPERIMENTAL}`,
    transform: (operation) => ({ ...operation, tags: ["experimental"] }),
  })

const commonErrors = [ForbiddenError, LocationNotFoundError, ServiceUnavailableError] as const
const itemErrors = [ArtifactNotFoundError, ...commonErrors] as const

/** Lives in the `server.experimental` group (see `groups/experimental.ts`). */
export const ArtifactEndpoints = [
  HttpApiEndpoint.get("artifacts.providers", "/api/experimental/artifacts/providers", {
    query: LocationQuery,
    success: Location.response(Schema.Array(Artifact.Provider)),
    error: commonErrors,
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(annotations("providers", "List artifact providers", "Return active artifact providers and default.")),
  HttpApiEndpoint.get("artifacts.list", "/api/experimental/artifacts", {
    query: ListQuery,
    success: Location.response(Schema.Array(Artifact.Info)),
    error: [SessionNotFoundError, ...commonErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(annotations("list", "List artifacts", "List published artifacts, newest update first.")),
  HttpApiEndpoint.post("artifacts.create", "/api/experimental/artifacts", {
    query: LocationQuery,
    payload: Artifact.CreateInput,
    success: Location.response(Artifact.Info),
    error: [InvalidRequestError, ProviderNotFoundError, SessionNotFoundError, ...commonErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      annotations(
        "create",
        "Create artifact",
        "Publish a new artifact through the selected or default artifact provider.",
      ),
    ),
  HttpApiEndpoint.get("artifacts.get", "/api/experimental/artifacts/:artifactID", {
    params,
    query: LocationQuery,
    success: Location.response(Artifact.Content),
    error: itemErrors,
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(annotations("get", "Read artifact", "Read an artifact's metadata and file contents.")),
  HttpApiEndpoint.patch("artifacts.update", "/api/experimental/artifacts/:artifactID", {
    params,
    query: LocationQuery,
    payload: Artifact.UpdateInput,
    success: Location.response(Artifact.Info),
    error: [InvalidRequestError, SessionNotFoundError, ...itemErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(annotations("update", "Update artifact", "Replace an artifact's files at the same ID and URL.")),
  HttpApiEndpoint.delete("artifacts.delete", "/api/experimental/artifacts/:artifactID", {
    params,
    query: LocationQuery,
    success: HttpApiSchema.NoContent,
    error: itemErrors,
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(annotations("delete", "Delete artifact", "Remove an artifact and its stored files.")),
  HttpApiEndpoint.get("artifacts.versions", "/api/experimental/artifacts/:artifactID/versions", {
    params,
    query: LocationQuery,
    success: Location.response(Schema.Array(Artifact.Version)),
    error: itemErrors,
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(annotations("versions", "List artifact versions", "List an artifact's retained versions, newest first.")),
  HttpApiEndpoint.get("artifacts.version", "/api/experimental/artifacts/:artifactID/versions/:version", {
    params: versionParams,
    query: LocationQuery,
    success: Location.response(Artifact.VersionContent),
    error: itemErrors,
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(annotations("version", "Read artifact version", "Read one version's metadata and file contents.")),
  HttpApiEndpoint.post("artifacts.restore", "/api/experimental/artifacts/:artifactID/versions/:version/restore", {
    params: versionParams,
    query: LocationQuery,
    payload: Schema.Struct({ sessionID: Schema.optional(Session.ID) }),
    success: Location.response(Artifact.Info),
    error: [InvalidRequestError, SessionNotFoundError, ...itemErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      annotations(
        "restore",
        "Restore artifact version",
        "Publish an earlier version's files again as a new version, keeping the history.",
      ),
    ),
  HttpApiEndpoint.post("artifacts.viewToken", "/api/experimental/artifacts/:artifactID/view-token", {
    params,
    query: LocationQuery,
    success: Location.response(Artifact.ViewToken),
    error: itemErrors,
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      annotations(
        "viewToken",
        "Issue artifact view token",
        "Issue a short-lived token scoped to viewing one local artifact and its relative assets.",
      ),
    ),
  HttpApiEndpoint.get("artifacts.dataList", "/api/experimental/artifacts/:artifactID/data/:collection", {
    params: dataCollectionParams,
    query: LocationQuery,
    success: Location.response(Schema.Array(Artifact.DataDocument)),
    error: [InvalidRequestError, ...itemErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      annotations("dataList", "List artifact data documents", "List all JSON documents in an artifact data collection."),
    ),
  HttpApiEndpoint.get("artifacts.dataGet", "/api/experimental/artifacts/:artifactID/data/:collection/:docID", {
    params: dataDocParams,
    query: LocationQuery,
    success: Location.response(Schema.NullOr(Artifact.DataDocument)),
    error: [InvalidRequestError, ...itemErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      annotations("dataGet", "Read artifact data document", "Read one JSON document from an artifact data collection."),
    ),
  HttpApiEndpoint.put("artifacts.dataSet", "/api/experimental/artifacts/:artifactID/data/:collection/:docID", {
    params: dataDocParams,
    query: LocationQuery,
    payload: Artifact.DataWriteInput,
    success: Location.response(Artifact.DataDocument),
    error: [InvalidRequestError, ...itemErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      annotations("dataSet", "Set artifact data document", "Create or replace one JSON document in an artifact data collection."),
    ),
  HttpApiEndpoint.patch("artifacts.dataUpdate", "/api/experimental/artifacts/:artifactID/data/:collection/:docID", {
    params: dataDocParams,
    query: LocationQuery,
    payload: Artifact.DataWriteInput,
    success: Location.response(Artifact.DataDocument),
    error: [InvalidRequestError, ...itemErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      annotations("dataUpdate", "Update artifact data document", "Merge top-level fields into an existing artifact data document."),
    ),
  HttpApiEndpoint.delete("artifacts.dataDelete", "/api/experimental/artifacts/:artifactID/data/:collection/:docID", {
    params: dataDocParams,
    query: LocationQuery,
    success: Location.response(Artifact.DataDeleteResult),
    error: [InvalidRequestError, ...itemErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      annotations("dataDelete", "Delete artifact data document", "Delete one JSON document from an artifact data collection."),
    ),
  HttpApiEndpoint.get("artifacts.view", "/api/experimental/artifacts/:artifactID/view/*", {
    params,
    query: LocationQuery,
    success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
    error: [FileNotFoundError, InvalidRequestError, ...itemErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(annotations("view", "View local artifact", "Serve HTML and static files from the local provider.")),
  HttpApiEndpoint.get("artifacts.viewTokenized", ARTIFACT_VIEW_TOKEN_PATH, {
    params: tokenParams,
    query: LocationQuery,
    success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
    error: [FileNotFoundError, InvalidRequestError, UnauthorizedError, ...itemErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      annotations(
        "viewTokenized",
        "View local artifact with token",
        "Serve HTML and static files from the local provider using a scoped view token.",
      ),
    ),
  HttpApiEndpoint.get("artifacts.viewVersion", "/api/experimental/artifacts/:artifactID/versions/:version/view/*", {
    params: versionParams,
    query: LocationQuery,
    success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
    error: [FileNotFoundError, InvalidRequestError, ...itemErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      annotations("viewVersion", "View local artifact version", "Serve HTML and static files of one retained version."),
    ),
  HttpApiEndpoint.get("artifacts.viewVersionTokenized", ARTIFACT_VIEW_VERSION_TOKEN_PATH, {
    params: versionTokenParams,
    query: LocationQuery,
    success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
    error: [FileNotFoundError, InvalidRequestError, UnauthorizedError, ...itemErrors],
  })
    .annotateMerge(locationQueryOpenApi)
    .annotateMerge(
      annotations(
        "viewVersionTokenized",
        "View local artifact version with token",
        "Serve HTML and static files of one retained version using a scoped view token.",
      ),
    ),
] as const
