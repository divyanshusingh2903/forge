import { lazy, onCleanup, Suspense } from "solid-js"
import { createStore } from "solid-js/store"
import { Icon } from "@opencode/ui/icon"
import {
  Command,
  createKeyed,
  MenuItem,
  Panel,
  SettingsPage,
  type MountedSession,
  type PanelTab,
  type Plugin,
} from "@opencode/plugin/gui"
import type { ArtifactInfo } from "@opencode/client/promise"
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
  const state = (session: MountedSession) => states[session.key] ?? unknown
  const find = (session: MountedSession, id: string) => state(session).items.find((item) => item.id === id)

  const open = (session: MountedSession, tab: string) =>
    layout.open(`${ctx.id}:${tab}`, session, layout.narrow() ? undefined : { tab: "select" })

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

        return session.server.client.experimental.artifacts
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
            setStates(key, (current) => ({
              enabled: current?.enabled,
              items: (current?.items ?? []).filter((item) => item.id !== removed),
            }))
          }
        }),
      )
    },
  )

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
          items={() => state(props.session).items}
          loaded={() => state(props.session).enabled !== undefined}
          find={(id) => find(props.session, id)}
          onOpen={(id) => open(props.session, id)}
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
