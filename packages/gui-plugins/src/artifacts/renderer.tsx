import { lazy, onCleanup, Suspense } from "solid-js"
import { createStore } from "solid-js/store"
import { Icon } from "@opencode/ui/icon"
import {
  Command,
  createKeyed,
  LinkHandler,
  MenuItem,
  Panel,
  SettingsPage,
  type Link,
  type MountedSession,
  type PanelTab,
  type Plugin,
  type SessionRef,
} from "@opencode/plugin/gui"
import { BuiltinArtifactActions } from "@opencode/plugin/gui/builtin"
import type { ArtifactInfo } from "@opencode/client/promise"
import type { ArtifactComment } from "./comment"
import { parseArtifactViewHref } from "./href"
import type ArtifactsDefinition from "./index"

/** The panel's id, which is also the narrow-screen view's tab id. */
const PANEL = "main"

/** The tab that lists the session's artifacts. Every other tab id is an artifact id. */
const LIST = "list"

type SessionArtifacts = {
  /** False while the server refuses artifacts (experimental.artifacts is off); undefined until the first answer. */
  readonly enabled: boolean | undefined
  /** Newest update first. */
  readonly items: readonly ArtifactInfo[]
}

const unknown: SessionArtifacts = { enabled: undefined, items: [] }

/**
 * The session's HTML artifacts: a list tab and one tab per open artifact in the side region. The server's artifact
 * service owns them; this plugin lists them and follows `artifact.item.*` events. Forge turns artifacts on by default,
 * and nothing shows while a configuration sets `experimental.artifacts` to false.
 */
const setup: Plugin.Setup<typeof ArtifactsDefinition> = (ctx) => {
  const sessions = ctx.sessions
  const layout = ctx.layout
  const [states, setStates] = createStore<Record<string, SessionArtifacts>>({})
  const [pinned, setPinned] = createStore<Record<string, number | undefined>>({})
  const [mobileSelected, setMobileSelected] = createStore<Record<string, string | undefined>>({})
  const pendingLoads = new Map<string, Promise<void>>()
  const state = (session: SessionRef) => states[session.key] ?? unknown
  const find = (session: SessionRef, id: string) => state(session).items.find((item) => item.id === id)
  const pinKey = (session: SessionRef, id: string) => `${session.key}\u0000${id}`

  const setPinnedVersion = (session: SessionRef, id: string, version: number | undefined) => {
    const latest = find(session, id)?.version
    const next = version === undefined || (latest !== undefined && version === latest) ? undefined : version
    setPinned(pinKey(session, id), next)
  }

  const open = (session: SessionRef, tab: string) =>
    layout.open(`${ctx.id}:${tab}`, session, layout.narrow() ? undefined : { tab: "select" })

  const openArtifact = (session: SessionRef, id: string, version?: number) => {
    setPinnedVersion(session, id, version)

    if (layout.narrow()) setMobileSelected(session.key, id)
    open(session, id)
  }

  const sessionFor = (link: Link) => {
    const current = sessions.current()

    if (!link.session) return current

    if (current?.key === link.session.key) return current

    return sessions.list().find((item) => item.key === link.session?.key)
  }

  // Loads the routed session's artifacts, then follows their events. It runs again when another session is routed,
  // the session moves, or its server reconnects, since events published meanwhile were missed.
  createKeyed(
    () => {
      const session = sessions.current()

      return session?.server.connected ? `${session.key}\u0000${session.directory}` : undefined
    },
    () => {
      const session = sessions.current()

      if (!session) return

      const key = session.key
      const controller = new AbortController()
      // An event heard while a list request runs may be missing from its answer, so that answer is fetched again.
      const loading = { active: false, stale: false }
      onCleanup(() => controller.abort())

      const load = (): Promise<void> => {
        loading.active = true
        loading.stale = false

        const request = session.server.client.experimental.artifacts
          .list({ sessionID: session.id, location: { directory: session.directory } }, { signal: controller.signal })
          .then(
            (result) => {
              if (controller.signal.aborted) return

              if (loading.stale) return load()
              loading.active = false
              setStates(key, { enabled: true, items: newestFirst(result.data) })
            },
            (cause: unknown) => {
              if (controller.signal.aborted) return
              loading.active = false

              // A server that has artifacts off answers Forbidden; any other failure leaves the state as it was.
              if (cause instanceof Error && cause.name === "ForbiddenError") setStates(key, { enabled: false, items: [] })
            },
          )
          .finally(() => {
            if (pendingLoads.get(key) === request) pendingLoads.delete(key)
          })

        pendingLoads.set(key, request)

        return request
      }

      void load()

      onCleanup(
        session.server.data.listen(({ details }) => {
          // Turning experimental.artifacts on or off changes whether the server answers at all.
          if (details.type === "config.updated") return void load()

          if (details.type === "artifact.item.created" || details.type === "artifact.item.updated") {
            const artifact = details.data.artifact

            if (artifact.sessionID !== session.id) return
            loading.stale = loading.active
            setStates(key, (current) => ({
              enabled: true,
              items: newestFirst([artifact, ...(current?.items ?? []).filter((item) => item.id !== artifact.id)]),
            }))

            return
          }

          if (details.type === "artifact.item.deleted" && details.data.sessionID === session.id) {
            const removed = details.data.artifactID
            loading.stale = loading.active
            setPinned(pinKey(session, removed), undefined)

            if (mobileSelected[key] === removed) setMobileSelected(key, undefined)
            const store = ctx.stores.comments(session)
            const stored = store.value?.items ?? []

            if (stored.some((item) => item.artifactID === removed)) {
              store.set({ items: stored.filter((item) => item.artifactID !== removed) })
            }

            setStates(key, (current) => ({
              enabled: current?.enabled,
              items: (current?.items ?? []).filter((item) => item.id !== removed),
            }))
          }
        }),
      )
    },
  )

  ctx.add(BuiltinArtifactActions, {
    status: ({ session, artifactID }) => {
      const current = state(session)

      if (current.enabled === undefined) return "unknown"

      if (current.enabled === false) return "unavailable"

      return find(session, artifactID) ? "available" : "deleted"
    },
    open: ({ session, artifactID, version }) => openArtifact(session, artifactID, version),
  })

  ctx.add(LinkHandler, {
    priority: 10,
    match: (link) => {
      const session = sessionFor(link)

      if (!session || state(session).enabled === false) return false

      return parseArtifactViewHref(link.href, session.server.url) !== undefined
    },
    exists: (link) => {
      const session = sessionFor(link)
      const parsed = session ? parseArtifactViewHref(link.href, session.server.url) : undefined

      if (!session || !parsed) return false
      const check = () => state(session).enabled === true && !!find(session, parsed.id)

      if (state(session).enabled !== undefined) return check()
      const pending = pendingLoads.get(session.key)

      return pending ? pending.then(check, () => false) : false
    },
    open: (link) => {
      const session = sessionFor(link)
      const parsed = session ? parseArtifactViewHref(link.href, session.server.url) : undefined

      if (!session || !parsed || state(session).enabled === false) return
      openArtifact(session, parsed.id, parsed.version)
    },
  })

  ctx.add(Command, (): Command | undefined => {
    const session = sessions.current()

    if (!session || state(session).enabled !== true) return undefined

    return {
      id: "open",
      title: ctx.t("command.open"),
      group: "View",
      editable: true,
      run: () => open(session, LIST),
    }
  })

  ctx.add(MenuItem, (): MenuItem | undefined => {
    const session = sessions.current()

    if (!session || state(session).enabled !== true) return undefined

    return {
      menu: "session.panel",
      id: "open",
      title: ctx.t("menu.open"),
      icon: "cube",
      keybind: `${ctx.id}.open`,
      order: 55,
      run() {
        const current = sessions.current()

        if (current) open(current, LIST)
      },
    }
  })

  const Views = lazy(() => import("./panel"))

  // One tab object per id for every session, so a session switch never renders a trigger again.
  const listTab: PanelTab = {
    id: LIST,
    get title() {
      return ctx.t("tab.title")
    },
    label: () => (
      <div class="flex items-center gap-1.5">
        <Icon name="cube" size="small" />
        <span>{ctx.t("tab.title")}</span>
      </div>
    ),
  }

  const artifactTabs = new Map<string, PanelTab>()

  const artifactTab = (id: string) => {
    const existing = artifactTabs.get(id)

    if (existing) return existing

    const titleOf = (session: MountedSession | undefined) =>
      (session ? find(session, id)?.title : undefined) ?? ctx.t("tab.untitled")

    const tab: PanelTab = {
      id,
      get title() {
        return titleOf(sessions.current())
      },
      label: (input) => (
        <div class="flex min-w-0 items-center gap-1.5">
          <Icon name="cube" size="small" />
          <span class="truncate">{titleOf(input.session)}</span>
        </div>
      ),
    }

    artifactTabs.set(id, tab)

    return tab
  }

  ctx.add(Panel, {
    id: PANEL,
    region: "side",
    get mobile() {
      const session = sessions.current()

      if (!session || state(session).enabled !== true) return undefined

      return {
        get title() {
          return ctx.t("mobile.title")
        },
        order: 60,
        // Promote to a top-level mobile tab once the session has artifacts; keep empty sessions under More.
        kind: state(session).items.length > 0 ? ("tab" as const) : ("menu" as const),
        icon: "cube" as const,
      }
    },
    list: (input) =>
      state(input.session).enabled === false
        ? []
        : input.open.flatMap((id) => {
            if (id === LIST) return [listTab]

            return id.startsWith("art_") ? [artifactTab(id)] : []
          }),
    render: (props) => (
      <Suspense>
        <Views
          // The narrow-screen view gets the panel's id: it lists the artifacts and opens one in place.
          view={props.tab.id === LIST || props.tab.id === PANEL ? "list" : "artifact"}
          mobile={props.tab.id === PANEL}
          id={props.tab.id}
          session={() => props.session}
          screen={props.screen}
          items={() => state(props.session).items}
          loaded={() => state(props.session).enabled !== undefined}
          find={(id) => find(props.session, id)}
          pinned={(id) => pinned[pinKey(props.session, id)]}
          onPin={(id, version) => setPinnedVersion(props.session, id, version)}
          mobileSelected={() => mobileSelected[props.session.key]}
          onMobileSelect={(id) => {
            if (id) setPinnedVersion(props.session, id, undefined)
            setMobileSelected(props.session.key, id)
          }}
          comments={(artifactID) =>
            (ctx.stores.comments(props.session).value?.items ?? []).filter(
              (item) => item.artifactID === artifactID && !item.resolved,
            )
          }
          onAddComment={(comment: ArtifactComment) => {
            const store = ctx.stores.comments(props.session)
            store.set({ items: [...(store.value?.items ?? []), comment] })
          }}
          onResolveComment={(commentID: string) => {
            const store = ctx.stores.comments(props.session)
            store.set({
              items: (store.value?.items ?? []).map((item) =>
                item.id === commentID ? { ...item, resolved: true } : item,
              ),
            })
          }}
          onOpen={(id) => openArtifact(props.session, id)}
          onDeleted={(id) => layout.close(`${ctx.id}:${id}`, props.session)}
        />
      </Suspense>
    ),
  })

  const SettingsRow = lazy(() => import("./settings"))

  ctx.add(SettingsPage, {
    id: "artifacts",
    page: "general",
    section: "general",
    get title() {
      return ctx.t("settings.title")
    },
    get entries() {
      return [{ id: "settings-artifacts", title: ctx.t("settings.title"), keywords: "artifacts html pages experimental" }]
    },
    render: () => (
      <Suspense>
        <SettingsRow />
      </Suspense>
    ),
  })
}

function newestFirst(items: readonly ArtifactInfo[]) {
  return items.toSorted((a, b) => b.time.updated - a.time.updated || b.id.localeCompare(a.id))
}

export default setup
