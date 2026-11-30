import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { OpenCode } from "@opencode/client"
import { Artifact } from "@opencode/core/artifact"
import { Effect, Option } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerAuth } from "../src/auth"
import { ServerFetch } from "../src/fetch"

const client = (handler: (request: Request) => Promise<Response>, password?: string) =>
  OpenCode.make({
    baseUrl: "http://opencode.local",
    headers: password === undefined ? undefined : { authorization: `Basic ${btoa(`opencode:${password}`)}` },
    fetch: Object.assign((input: string | URL | Request, init?: RequestInit) => handler(new Request(input, init)), {
      preconnect: fetch.preconnect,
    }),
  })

it.live("manages local and plugin-backed artifacts through /api/experimental/artifacts when enabled", () =>
  Effect.gen(function* () {
    const dir = (yield* tmpdirScoped("opencode-artifact-api-")).path
    const global = path.join(dir, "global")
    const enabled = path.join(dir, "enabled")
    const enabledOther = path.join(dir, "enabled-other")
    const disabled = path.join(dir, "disabled")
    const pluginDir = path.join(dir, "custom-artifact-plugin")

    yield* Effect.promise(async () => {
      await Promise.all([global, enabled, enabledOther, disabled, pluginDir].map((item) => fs.mkdir(item, { recursive: true })))
      await fs.writeFile(
        path.join(pluginDir, "package.json"),
        JSON.stringify({ name: "custom-artifact-plugin", type: "module", exports: "./index.js" }),
      )
      await fs.writeFile(
        path.join(pluginDir, "index.js"),
        `
const store = new Map()
const decoder = new TextDecoder()
const encoder = new TextEncoder()
export default {
  id: "test-s3-artifacts",
  async setup(ctx) {
    await ctx.experimental.artifact.transform((editor) => {
      editor.add({
        id: "s3",
        name: "S3 Static",
        capabilities: ["static"],
        prompt: "Artifacts go to a static S3 bucket.",
        async create(input) {
          store.set(input.id, Object.fromEntries(Object.entries(input.files).map(([k, v]) => [k, decoder.decode(v)])))
          return { url: "https://artifacts.example.test/" + input.id + "/" }
        },
        async read(id) {
          const item = store.get(id) ?? {}
          return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, encoder.encode(v)]))
        },
        async update(id, input) {
          store.set(id, Object.fromEntries(Object.entries(input.files).map(([k, v]) => [k, decoder.decode(v)])))
          return { url: "https://artifacts.example.test/" + id + "/" }
        },
        async delete(id) {
          store.delete(id)
        },
      })
    })
  },
}
`,
      )
      await fs.writeFile(
        path.join(enabled, "opencode.json"),
        JSON.stringify({
          plugins: [{ package: pluginDir }],
          experimental: { artifacts: true },
        }),
      )
      // Artifacts are on unless a config turns them off; this project leaves the flag out.
      await fs.writeFile(path.join(enabledOther, "opencode.json"), JSON.stringify({}))
      await fs.writeFile(path.join(disabled, "opencode.json"), JSON.stringify({ experimental: { artifacts: false } }))
    })

    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: path.join(dir, "opencode.db") },
      config: { directory: global, project: true, claude: false },
      models: { fetch: false },
      fs: { filewatcher: false },
    })
    const api = client(handler)

    yield* Effect.promise(async () => {
      // A location that turns artifacts off returns ForbiddenError
      await expect(
        api.experimental.artifacts.list({ location: { directory: disabled } }),
      ).rejects.toMatchObject({ _tag: "ForbiddenError" })

      // Providers list includes built-in local (default) and plugin-registered s3
      const providers = await api.experimental.artifacts.providers({ location: { directory: enabled } })
      expect(providers.data).toEqual([
        { id: "local", name: "Local", capabilities: ["static"], default: true },
        { id: "s3", name: "S3 Static", capabilities: ["static"], default: false },
      ])

      const session = await api.session.create({ location: { directory: enabled } })

      // Create local multi-file artifact linked to session
      const created = await api.experimental.artifacts.create({
        location: { directory: enabled },
        sessionID: session.id,
        title: "Wait stats",
        files: {
          "index.html": "<!doctype html><h1>v1</h1><script src='./assets/app.js'></script>",
          "assets/app.js": "window.VERSION = 1",
        },
      })

      // Oversized create and update fail with an actionable InvalidRequestError
      await expect(
        api.experimental.artifacts.create({
          location: { directory: enabled },
          sessionID: session.id,
          title: "Oversized",
          files: { "index.html": "x".repeat(Artifact.MaxBytes + 1) },
        }),
      ).rejects.toMatchObject({ _tag: "InvalidRequestError", kind: "artifact_invalid", field: "files" })

      await expect(
        api.experimental.artifacts.update({
          location: { directory: enabled },
          artifactID: created.data.id,
          files: { "index.html": "x".repeat(Artifact.MaxBytes + 1) },
        }),
      ).rejects.toMatchObject({ _tag: "InvalidRequestError", kind: "artifact_invalid", field: "files" })
      expect(created.data).toMatchObject({
        provider: "local",
        sessionID: session.id,
        title: "Wait stats",
        entry: "index.html",
        url: `/api/experimental/artifacts/${encodeURIComponent(created.data.id)}/view/`,
      })

      // Redirects /view -> /view/ with 308 so relative "./assets/*" resolves
      const redirect = await handler(
        new Request(`http://opencode.local/api/experimental/artifacts/${created.data.id}/view`),
      )
      expect(redirect.status).toBe(308)
      expect(redirect.headers.get("location")).toBe(`/api/experimental/artifacts/${created.data.id}/view/`)

      // Serves entry HTML and relative JS in a sandboxed opaque origin without requiring location query
      const v1Html = await handler(
        new Request(`http://opencode.local/api/experimental/artifacts/${created.data.id}/view/`),
      )
      expect(v1Html.status).toBe(200)
      expect(v1Html.headers.get("content-type")).toContain("text/html")
      expect(v1Html.headers.get("content-security-policy")).toBe(
        "sandbox allow-scripts allow-forms allow-popups allow-modals",
      )
      expect(await v1Html.text()).toContain("<h1>v1</h1>")

      // Sessionless SDK artifact also resolves its stored directory at /view/
      const sessionless = await api.experimental.artifacts.create({
        location: { directory: enabled },
        title: "Standalone report",
        files: { "index.html": "<h1>no-session</h1>" },
      })
      const sessionlessHtml = await handler(
        new Request(`http://opencode.local${sessionless.data.url}`),
      )
      expect(sessionlessHtml.status).toBe(200)
      expect(await sessionlessHtml.text()).toContain("<h1>no-session</h1>")

      // Another enabled project cannot list, read, update, or delete this project's artifacts
      const otherList = await api.experimental.artifacts.list({ location: { directory: enabledOther } })
      expect(otherList.data).toEqual([])
      await expect(
        api.experimental.artifacts.get({ artifactID: created.data.id, location: { directory: enabledOther } }),
      ).rejects.toMatchObject({ _tag: "ArtifactNotFoundError" })
      await expect(
        api.experimental.artifacts.delete({ artifactID: created.data.id, location: { directory: enabledOther } }),
      ).rejects.toMatchObject({ _tag: "ArtifactNotFoundError" })

      const v1Js = await handler(
        new Request(`http://opencode.local/api/experimental/artifacts/${created.data.id}/view/assets/app.js`),
      )
      expect(v1Js.status).toBe(200)
      expect(await v1Js.text()).toBe("window.VERSION = 1")

      // Update replaces files at the same ID and URL
      const updated = await api.experimental.artifacts.update({
        artifactID: created.data.id,
        files: {
          "index.html": "<!doctype html><h1>v2</h1>",
        },
      })
      expect(updated.data.url).toBe(created.data.url)

      const latestHtml = await handler(
        new Request(`http://opencode.local/api/experimental/artifacts/${created.data.id}/view/`),
      )
      expect(await latestHtml.text()).toContain("<h1>v2</h1>")

      // Every publish is a retained version, newest first
      expect(updated.data.version).toBe(2)
      const versions = await api.experimental.artifacts.versions({ artifactID: created.data.id })
      expect(versions.data.map((item) => item.version)).toEqual([2, 1])
      const first = await api.experimental.artifacts.version({ artifactID: created.data.id, version: "1" })
      expect(first.data.files["assets/app.js"]).toBe("window.VERSION = 1")
      await expect(
        api.experimental.artifacts.version({ artifactID: created.data.id, version: "9" }),
      ).rejects.toMatchObject({ _tag: "ArtifactNotFoundError" })

      // A version serves under its own prefix, so its relative assets resolve to the same version
      const versionPrefix = `/api/experimental/artifacts/${created.data.id}/versions/1/view`
      const versionRedirect = await handler(new Request(`http://opencode.local${versionPrefix}`))
      expect(versionRedirect.status).toBe(308)
      expect(versionRedirect.headers.get("location")).toBe(`${versionPrefix}/`)
      const versionHtml = await handler(new Request(`http://opencode.local${versionPrefix}/`))
      expect(versionHtml.headers.get("content-security-policy")).toBe(
        "sandbox allow-scripts allow-forms allow-popups allow-modals",
      )
      expect(await versionHtml.text()).toContain("<h1>v1</h1>")
      const versionJs = await handler(new Request(`http://opencode.local${versionPrefix}/assets/app.js`))
      expect(await versionJs.text()).toBe("window.VERSION = 1")
      const missingVersion = await handler(
        new Request(`http://opencode.local/api/experimental/artifacts/${created.data.id}/versions/9/view/`),
      )
      expect(missingVersion.status).toBe(404)

      // Restoring publishes version 1's files as version 3
      const restored = await api.experimental.artifacts.restore({
        artifactID: created.data.id,
        version: "1",
        sessionID: session.id,
      })
      expect(restored.data).toMatchObject({ version: 3, url: created.data.url })
      const restoredJs = await handler(
        new Request(`http://opencode.local/api/experimental/artifacts/${created.data.id}/view/assets/app.js`),
      )
      expect(await restoredJs.text()).toBe("window.VERSION = 1")

      // Per-request override to plugin-registered "s3" provider
      const remote = await api.experimental.artifacts.create({
        location: { directory: enabled },
        sessionID: session.id,
        provider: "s3",
        title: "Shared bundle",
        files: { "index.html": "<p>remote</p>" },
      })
      expect(remote.data).toMatchObject({
        provider: "s3",
        url: `https://artifacts.example.test/${remote.data.id}/`,
      })

      const fetchedRemote = await api.experimental.artifacts.get({
        artifactID: remote.data.id,
        location: { directory: enabled },
      })
      expect(fetchedRemote.data.files).toEqual({ "index.html": "<p>remote</p>" })

      const listedS3 = await api.experimental.artifacts.list({
        sessionID: session.id,
        provider: "s3",
      })
      expect(listedS3.data.map((item) => item.id)).toEqual([remote.data.id])

      // Delete removes record and returns 404 thereafter
      await api.experimental.artifacts.delete({ artifactID: created.data.id, location: { directory: enabled } })
      await expect(
        api.experimental.artifacts.get({ artifactID: created.data.id, location: { directory: enabled } }),
      ).rejects.toMatchObject({
        _tag: "ArtifactNotFoundError",
      })
    })
  }),
  // It builds three servers and takes just over the default five seconds on a loaded Windows runner.
  30_000,
)

it.live(
  "issues short-lived artifact view tokens for password-protected servers with relative assets and strict scope",
  () =>
    Effect.gen(function* () {
      const dir = (yield* tmpdirScoped("opencode-artifact-auth-")).path
      const global = path.join(dir, "global")
      const project = path.join(dir, "project")
      const password = "secret-password"

      yield* Effect.promise(async () => {
        await Promise.all([global, project].map((item) => fs.mkdir(item, { recursive: true })))
        await fs.writeFile(path.join(project, "opencode.json"), JSON.stringify({}))
      })

      const handler = yield* ServerFetch.make({
        app: { version: "test" },
        database: { path: path.join(dir, "opencode.db") },
        config: { directory: global, project: true, claude: false },
        models: { fetch: false },
        fs: { filewatcher: false },
        password,
      })
      const api = client(handler, password)

      yield* Effect.promise(async () => {
        const session = await api.session.create({ location: { directory: project }, title: "Artifact auth" })
        const alpha = await api.experimental.artifacts.create({
          location: { directory: project },
          sessionID: session.id,
          title: "Alpha",
          files: {
            "index.html": '<script src="assets/app.js"></script><p>v1</p>',
            "assets/app.js": "window.ALPHA = 1",
          },
        })
        await api.experimental.artifacts.update({
          artifactID: alpha.data.id,
          location: { directory: project },
          sessionID: session.id,
          files: {
            "index.html": '<script src="assets/app.js"></script><p>v2</p>',
            "assets/app.js": "window.ALPHA = 2",
          },
        })
        const beta = await api.experimental.artifacts.create({
          location: { directory: project },
          sessionID: session.id,
          title: "Beta",
          files: { "index.html": "<p>beta</p>" },
        })

        // Untokenized views and token minting still require server authentication.
        const unauthView = await handler(
          new Request(`http://opencode.local/api/experimental/artifacts/${alpha.data.id}/view/`),
        )
        expect(unauthView.status).toBe(401)
        const unauthMint = await handler(
          new Request(`http://opencode.local/api/experimental/artifacts/${alpha.data.id}/view-token`, {
            method: "POST",
          }),
        )
        expect(unauthMint.status).toBe(401)

        // Minting a scoped token serves latest and pinned versions plus relative assets without an Authorization header.
        const issued = await api.experimental.artifacts.viewToken({
          artifactID: alpha.data.id,
          location: { directory: project },
        })
        expect(issued.data.expiresIn).toBe(ServerAuth.ARTIFACT_VIEW_TTL_SECONDS)
        const token = encodeURIComponent(issued.data.token)

        const bare = await handler(
          new Request(`http://opencode.local/api/experimental/artifacts/${alpha.data.id}/view/t/${token}?v=2.0`),
        )
        expect(bare.status).toBe(308)
        expect(bare.headers.get("location")).toBe(
          `/api/experimental/artifacts/${alpha.data.id}/view/t/${token}/?v=2.0`,
        )

        const html = await handler(
          new Request(`http://opencode.local/api/experimental/artifacts/${alpha.data.id}/view/t/${token}/`),
        )
        expect(html.status).toBe(200)
        expect(html.headers.get("content-security-policy")).toBe(
          "sandbox allow-scripts allow-forms allow-popups allow-modals",
        )
        expect(html.headers.get("x-content-type-options")).toBe("nosniff")
        expect(html.headers.get("referrer-policy")).toBe("no-referrer")
        expect(await html.text()).toContain("<p>v2</p>")

        const asset = await handler(
          new Request(`http://opencode.local/api/experimental/artifacts/${alpha.data.id}/view/t/${token}/assets/app.js`),
        )
        expect(asset.status).toBe(200)
        expect(await asset.text()).toBe("window.ALPHA = 2")

        const v1Html = await handler(
          new Request(`http://opencode.local/api/experimental/artifacts/${alpha.data.id}/versions/1/view/t/${token}/`),
        )
        expect(v1Html.status).toBe(200)
        expect(await v1Html.text()).toContain("<p>v1</p>")

        const v1Asset = await handler(
          new Request(
            `http://opencode.local/api/experimental/artifacts/${alpha.data.id}/versions/1/view/t/${token}/assets/app.js`,
          ),
        )
        expect(v1Asset.status).toBe(200)
        expect(await v1Asset.text()).toBe("window.ALPHA = 1")

        // Scope: artifact A's token cannot read artifact B or any other API route.
        const wrongArtifact = await handler(
          new Request(`http://opencode.local/api/experimental/artifacts/${beta.data.id}/view/t/${token}/`),
        )
        expect(wrongArtifact.status).toBe(401)
        const wrongVersionArtifact = await handler(
          new Request(`http://opencode.local/api/experimental/artifacts/${beta.data.id}/versions/1/view/t/${token}/`),
        )
        expect(wrongVersionArtifact.status).toBe(401)
        const invalidBare = await handler(
          new Request(`http://opencode.local/api/experimental/artifacts/${alpha.data.id}/view/t/bogus`),
        )
        expect(invalidBare.status).toBe(401)
        const otherRouteBasic = await handler(
          new Request("http://opencode.local/api/experimental/artifacts", {
            headers: { authorization: `Basic ${btoa(`opencode:${issued.data.token}`)}` },
          }),
        )
        expect(otherRouteBasic.status).toBe(401)
        const otherRouteQuery = await handler(
          new Request(
            `http://opencode.local/api/experimental/artifacts?auth_token=${encodeURIComponent(btoa(`opencode:${issued.data.token}`))}`,
          ),
        )
        expect(otherRouteQuery.status).toBe(401)

        // Expiry: an expired token is rejected.
        const expired = ServerAuth.issueArtifactView(
          { password: Option.some(password), username: "opencode" },
          alpha.data.id,
          Date.now() - ServerAuth.ARTIFACT_VIEW_TTL_SECONDS * 1000 - 1_000,
        )
        if (!expired) throw new Error("Expected an expired token")
        const expiredResponse = await handler(
          new Request(
            `http://opencode.local/api/experimental/artifacts/${alpha.data.id}/view/t/${encodeURIComponent(expired)}/`,
          ),
        )
        expect(expiredResponse.status).toBe(401)
      })
    }),
  // Builds a full server with SQLite and plugins, which can exceed the 5s default on loaded Windows runners.
  15_000,
)

it.live(
  "serves per-artifact data store endpoints and injects the window.forge.data bridge into HTML views",
  () =>
    Effect.gen(function* () {
      const dir = (yield* tmpdirScoped("opencode-artifact-data-api-")).path
      const global = path.join(dir, "global")
      const workspace = path.join(dir, "workspace")

      yield* Effect.promise(async () => {
        await Promise.all([global, workspace].map((item) => fs.mkdir(item, { recursive: true })))
        await fs.writeFile(path.join(workspace, "opencode.json"), JSON.stringify({ experimental: { artifacts: true } }))
      })

      const handler = yield* ServerFetch.make({
        app: { version: "test" },
        database: { path: path.join(dir, "opencode.db") },
        config: { directory: global, project: true, claude: false },
        models: { fetch: false },
        fs: { filewatcher: false },
      })
      const api = client(handler)

      yield* Effect.promise(async () => {
        const session = await api.session.create({ location: { directory: workspace } })
        const rawHtml = "<!doctype html><html><head><title>Ledger</title></head><body><h1>Ledger</h1></body></html>"
        const created = await api.experimental.artifacts.create({
          location: { directory: workspace },
          sessionID: session.id,
          title: "Ledger",
          files: { "index.html": rawHtml },
        })

        // Served HTML gets the window.forge.data bridge while stored source stays untouched.
        const viewResponse = await handler(
          new Request(`http://opencode.local/api/experimental/artifacts/${created.data.id}/view/`),
        )
        expect(viewResponse.status).toBe(200)
        const servedHtml = await viewResponse.text()
        expect(servedHtml).toContain("data-forge-artifact-bridge")
        expect(servedHtml).toContain("forge.artifact.data")
        expect(servedHtml).toContain("forge.artifact.comment")
        const stored = await api.experimental.artifacts.get({
          location: { directory: workspace },
          artifactID: created.data.id,
        })
        expect(stored.data.files["index.html"]).toBe(rawHtml)

        // CRUD through /api/experimental/artifacts/:id/data/...
        const missing = await api.experimental.artifacts.dataGet({
          location: { directory: workspace },
          artifactID: created.data.id,
          collection: "entries",
          docID: "row_1",
        })
        expect(missing.data).toBeNull()

        const saved = await api.experimental.artifacts.dataSet({
          location: { directory: workspace },
          artifactID: created.data.id,
          collection: "entries",
          docID: "row_1",
          value: { label: "Rent", amount: 1200, paid: false },
        })
        expect(saved.data.value).toEqual({ label: "Rent", amount: 1200, paid: false })

        const patched = await api.experimental.artifacts.dataUpdate({
          location: { directory: workspace },
          artifactID: created.data.id,
          collection: "entries",
          docID: "row_1",
          value: { paid: true },
        })
        expect(patched.data.value).toEqual({ label: "Rent", amount: 1200, paid: true })

        // Republishing preserves persisted data.
        await api.experimental.artifacts.update({
          location: { directory: workspace },
          artifactID: created.data.id,
          files: { "index.html": "<!doctype html><html><head><title>Ledger v2</title></head><body><h1>v2</h1></body></html>" },
        })
        const listed = await api.experimental.artifacts.dataList({
          location: { directory: workspace },
          artifactID: created.data.id,
          collection: "entries",
        })
        expect(listed.data.map((doc) => [doc.id, doc.value])).toEqual([["row_1", { label: "Rent", amount: 1200, paid: true }]])

        // Oversized document fails with HTTP 400 InvalidRequestError.
        await expect(
          api.experimental.artifacts.dataSet({
            location: { directory: workspace },
            artifactID: created.data.id,
            collection: "entries",
            docID: "too_big",
            value: { data: "z".repeat(Artifact.MaxDataDocumentBytes) },
          }),
        ).rejects.toMatchObject({ _tag: "InvalidRequestError", kind: "artifact_invalid", field: "value" })

        const deleted = await api.experimental.artifacts.dataDelete({
          location: { directory: workspace },
          artifactID: created.data.id,
          collection: "entries",
          docID: "row_1",
        })
        expect(deleted.data.deleted).toBe(true)
      })
    }),
  15_000,
)
