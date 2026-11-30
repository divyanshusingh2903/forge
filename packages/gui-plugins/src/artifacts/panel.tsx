import { createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js"
import { Button } from "@opencode/ui/button"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Select } from "@opencode/ui/select"
import { showToast } from "@opencode/ui/toast"
import { Tooltip } from "@opencode/ui/tooltip"
import {
  createKeyed,
  createLatest,
  usePlugin,
  type DialogHandle,
  type MountedSession,
  type SessionScreen,
} from "@opencode/plugin/gui"
import type { ArtifactInfo } from "@opencode/client/promise"
import { uuid } from "@opencode/util/uuid"
import { forwardArtifactDataChange, handleArtifactDataMessage, type ArtifactDataBridgeApi } from "./bridge"
import {
  artifactCommentNote,
  parseArtifactCommentMessage,
  setArtifactCommentMode,
  type ArtifactComment,
  type PickedArtifactTarget,
} from "./comment"
import type ArtifactsDefinition from "./index"

type Props = {
  /** `list` for the list tab and the narrow-screen view, `artifact` for one artifact's tab. */
  view: "list" | "artifact"
  /** The narrow-screen view, which opens an artifact in place instead of in a tab. */
  mobile: boolean
  /** The tab id; the artifact id for an artifact tab. */
  id: string
  session: () => MountedSession
  screen: SessionScreen
  items: () => readonly ArtifactInfo[]
  /** The server answered at least once, so a missing artifact is known to be gone. */
  loaded: () => boolean
  find: (id: string) => ArtifactInfo | undefined
  pinned: (id: string) => number | undefined
  onPin: (id: string, version: number | undefined) => void
  mobileSelected: () => string | undefined
  onMobileSelect: (id: string | undefined) => void
  comments: (artifactID: string) => readonly ArtifactComment[]
  onAddComment: (comment: ArtifactComment) => void
  onResolveComment: (commentID: string) => void
  onOpen: (id: string) => void
  onDeleted: (id: string) => void
}

/** One tab of the Artifacts panel: the session's list, or one artifact. */
export default function ArtifactsPane(props: Props) {
  if (props.view === "artifact") return <ArtifactView {...props} artifactID={props.id} />

  if (!props.mobile) return <ArtifactList {...props} />

  // The narrow-screen view has no tab strip, so it opens an artifact in place with a way back.
  return (
    <Show
      when={props.mobileSelected()}
      keyed
      fallback={<ArtifactList {...props} onOpen={(id) => props.onMobileSelect(id)} />}
    >
      {(id) => (
        <ArtifactView
          {...props}
          artifactID={id}
          onBack={() => props.onMobileSelect(undefined)}
          onDeleted={() => props.onMobileSelect(undefined)}
        />
      )}
    </Show>
  )
}

function ArtifactList(props: Props) {
  const ctx = usePlugin<typeof ArtifactsDefinition>()
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })

  return (
    <div data-component="artifacts-list" data-scrollable class="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3">
      <Show
        when={props.items().length > 0}
        fallback={
          <Show when={props.loaded()}>
            <div class="flex flex-col gap-1 py-6 text-center">
              <p class="text-[13px] [font-weight:530] text-v2-text-text-base">{ctx.t("empty.title")}</p>
              <p class="text-[12px] text-v2-text-text-muted">{ctx.t("empty.description")}</p>
            </div>
          </Show>
        }
      >
        <p class="text-[12px] text-v2-text-text-muted">{ctx.plural("count", props.items().length)}</p>
        <ul class="flex flex-col gap-1">
          <For each={props.items()}>
            {(item) => (
              <li>
                <button
                  type="button"
                  data-slot="artifacts-row"
                  class="flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-start hover:bg-v2-background-bg-layer-01 focus-visible:bg-v2-background-bg-layer-01"
                  aria-label={ctx.t("list.open", { title: item.title })}
                  onClick={() => props.onOpen(item.id)}
                >
                  <Icon name="cube" size="small" class="shrink-0 text-v2-text-text-muted" />
                  <span class="min-w-0 flex-1 truncate text-[13px] text-v2-text-text-base">{item.title}</span>
                  <span class="shrink-0 text-[12px] text-v2-text-text-muted">
                    {ctx.t("list.version", { version: item.version })} · {time.format(item.time.updated)}
                  </span>
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  )
}

function ArtifactView(props: Props & { artifactID: string; onBack?: () => void }) {
  const ctx = usePlugin<typeof ArtifactsDefinition>()
  const info = () => props.find(props.artifactID)
  const client = () => props.session().server.client.experimental.artifacts
  const location = () => ({ directory: props.session().directory })

  // The version shown; undefined follows the latest, so a republish shows at once.
  const pinned = () => {
    const value = props.pinned(props.artifactID)
    const latest = info()?.version

    return value !== undefined && (latest === undefined || value !== latest) ? value : undefined
  }

  const setPinned = (version: number | undefined) => props.onPin(props.artifactID, version)
  const [mode, setMode] = createSignal<"page" | "source">("page")
  const [reloads, setReloads] = createSignal(0)
  const [copied, setCopied] = createSignal(false)
  const [timer, setTimer] = createSignal<ReturnType<typeof setTimeout>>()
  const [frame, setFrame] = createSignal<HTMLIFrameElement>()
  const [commenting, setCommenting] = createSignal(false)
  const [picked, setPicked] = createSignal<{ readonly version: number; readonly target: PickedArtifactTarget }>()
  const [draft, setDraft] = createSignal("")
  const [commentsOpen, setCommentsOpen] = createSignal(true)
  const [commentInput, setCommentInput] = createSignal<HTMLTextAreaElement>()
  onCleanup(() => clearTimeout(timer()))

  const openComments = () => props.comments(props.artifactID)

  const toggleCommenting = (next?: boolean) => {
    const enabled = next ?? !commenting()

    if (enabled && mode() !== "page") setMode("page")

    if (enabled) setPicked(undefined)
    setCommenting(enabled)
    const target = frame()
    setArtifactCommentMode(target?.contentWindow, enabled)

    if (enabled) target?.focus()
  }

  const submitComment = () => {
    const selection = picked()
    const current = info()
    const text = draft().trim()

    if (!selection || !current || !text) return
    const commentID = uuid()

    props.screen.composer.attach(
      artifactCommentNote({
        origin: ctx.id,
        artifactID: props.artifactID,
        title: current.title,
        version: selection.version,
        target: selection.target,
        comment: text,
        subtitle: ctx.t("view.commentSubtitle", { title: current.title, version: selection.version }),
        commentID,
      }),
    )
    props.onAddComment({
      id: commentID,
      artifactID: props.artifactID,
      version: selection.version,
      target: selection.target,
      comment: text,
      created: Date.now(),
      resolved: false,
    })
    setPicked(undefined)
    setDraft("")
    setCommentsOpen(true)
    props.screen.composer.focus()
  }

  createKeyed(
    () => {
      const session = props.session()

      return `${session.key}\u0000${session.directory}\u0000${props.artifactID}`
    },
    () => {
      const session = props.session()
      const artifacts = session.server.client.experimental.artifacts
      const loc = { directory: session.directory }

      const api: ArtifactDataBridgeApi = {
        list: (collection) =>
          artifacts.dataList({ artifactID: props.artifactID, collection, location: loc }).then((res) => res.data),
        get: (collection, docID) =>
          artifacts.dataGet({ artifactID: props.artifactID, collection, docID, location: loc }).then((res) => res.data),
        set: (collection, docID, value) =>
          artifacts
            .dataSet({ artifactID: props.artifactID, collection, docID, location: loc, value })
            .then((res) => res.data),
        update: (collection, docID, value) =>
          artifacts
            .dataUpdate({ artifactID: props.artifactID, collection, docID, location: loc, value })
            .then((res) => res.data),
        delete: (collection, docID) =>
          artifacts
            .dataDelete({ artifactID: props.artifactID, collection, docID, location: loc })
            .then((res) => res.data),
      }

      const onMessage = (event: MessageEvent) => {
        const expectedWindow = frame()?.contentWindow

        const commentMsg = parseArtifactCommentMessage({
          source: event.source,
          data: event.data,
          expectedWindow,
          artifactID: props.artifactID,
        })

        if (commentMsg) {
          setCommenting(false)

          if (commentMsg.kind === "pick") {
            setPicked({ version: shown() ?? info()?.version ?? 1, target: commentMsg.target })
            setDraft("")
            requestAnimationFrame(() => commentInput()?.focus())
          }

          return
        }

        void handleArtifactDataMessage({
          source: event.source,
          data: event.data,
          expectedWindow,
          artifactID: props.artifactID,
          api,
        })
      }

      window.addEventListener("message", onMessage)
      onCleanup(() => {
        setArtifactCommentMode(frame()?.contentWindow, false)
        window.removeEventListener("message", onMessage)
      })

      onCleanup(
        session.server.data.listen(({ details }) => {
          if (details.type !== "artifact.data.changed" || details.data.artifactID !== props.artifactID) return
          forwardArtifactDataChange(frame()?.contentWindow, {
            collection: details.data.collection,
            docID: details.data.docID,
            action: details.data.action,
            document: details.data.document,
          })
        }),
      )
    },
  )

  // Versions are served from this server only for the local provider; another provider's URL is its own.
  const local = () => info()?.provider === "local"
  const shown = () => pinned() ?? info()?.version
  // A frame cannot send a password server's credentials, so local artifacts mint a short-lived scoped view token.
  const needsToken = () => local() && props.session().server.password !== undefined
  const [viewToken, setViewToken] = createSignal<string>()
  const hasToken = createMemo(() => viewToken() !== undefined)

  createKeyed(
    () => {
      const session = props.session()

      return needsToken() && session.server.connected
        ? `${session.key}\u0000${session.directory}\u0000${props.artifactID}\u0000${session.server.password}`
        : undefined
    },
    () => {
      const controller = new AbortController()
      const [refreshTimer, setRefreshTimer] = createSignal<ReturnType<typeof setTimeout>>()

      const clear = () => {
        clearTimeout(refreshTimer())
        setRefreshTimer(undefined)
      }

      onCleanup(() => {
        controller.abort()
        clear()
      })

      setViewToken(undefined)

      const mint = () => {
        clear()
        void client()
          .viewToken({ artifactID: props.artifactID, location: location() }, { signal: controller.signal })
          .then(
            (result) => {
              if (controller.signal.aborted) return
              setViewToken(result.data.token)
              // Refresh before expiry so reloads, version switches and Open in browser stay authorized.
              const refreshMs = Math.max(10_000, Math.floor(result.data.expiresIn * 800))
              setRefreshTimer(setTimeout(mint, refreshMs))
            },
            () => undefined,
          )
      }

      mint()
    },
    { otherwise: () => setViewToken(undefined) },
  )

  const versions = createLatest(
    () => (local() ? info()?.version : undefined),
    (_latest, signal) =>
      client()
        .versions({ artifactID: props.artifactID, location: location() }, { signal })
        .then((result) => result.data.map((item) => item.version)),
  )

  const buildSrc = (token: string | undefined) => {
    const current = info()

    if (!current) return undefined

    if (needsToken() && !token) return undefined

    const version = pinned()
    const id = encodeURIComponent(props.artifactID)

    const path = needsToken()
      ? version === undefined
        ? `/api/experimental/artifacts/${id}/view/t/${encodeURIComponent(token!)}/`
        : `/api/experimental/artifacts/${id}/versions/${version}/view/t/${encodeURIComponent(token!)}/`
      : version === undefined
        ? current.url
        : `/api/experimental/artifacts/${id}/versions/${version}/view/`

    const base = props.session().server.url
    const url = new URL(path, base.endsWith("/") ? base : `${base}/`)
    // A new version or a reload is a new URL, so the frame loads it again; a pinned version stays put.
    url.searchParams.set("v", `${shown()}.${reloads()}`)

    return url.href
  }

  // Wait for the initial token, then ignore background refreshes so a live interactive page does not reload.
  const src = createMemo(() => {
    if (needsToken() && !hasToken()) return undefined

    return buildSrc(untrack(viewToken))
  })

  const readSource = (signal?: AbortSignal) => {
    const version = pinned()

    if (version === undefined)
      return client()
        .get({ artifactID: props.artifactID, location: location() }, { signal })
        .then((result) => result.data.files[result.data.info.entry] ?? "")

    return client()
      .version({ artifactID: props.artifactID, version: String(version), location: location() }, { signal })
      .then((result) => result.data.files[result.data.version.entry] ?? "")
  }

  const source = createLatest(
    () => (mode() === "source" ? `${shown()}.${reloads()}` : undefined),
    (_key, signal) => readSource(signal),
  )

  const fail = (cause: unknown) =>
    showToast({
      variant: "error",
      title: ctx.t("common.requestFailed"),
      description: cause instanceof Error ? cause.message : String(cause),
    })

  const copy = () =>
    readSource()
      .then((text) => ctx.system.copy(text))
      .then(() => {
        setCopied(true)
        clearTimeout(timer())
        setTimer(setTimeout(() => setCopied(false), 1500))
      }, fail)

  const save = () =>
    readSource().then(
      (content) => ctx.system.save({ name: `${fileName(info()?.title ?? props.artifactID)}.html`, content }),
      fail,
    )

  const restore = (version: number) =>
    client()
      .restore({
        artifactID: props.artifactID,
        version: String(version),
        sessionID: props.session().id,
        location: location(),
      })
      .then(() => setPinned(undefined), fail)

  const remove = () =>
    ctx.dialogs.open((dialog) => (
      <DeleteDialog
        title={info()?.title ?? props.artifactID}
        dialog={dialog}
        onConfirm={() =>
          client()
            .delete({ artifactID: props.artifactID, location: location() })
            .then(() => {
              dialog.close()
              props.onDeleted(props.artifactID)
            }, fail)
        }
      />
    ))

  return (
    <div data-component="artifacts-view" class="flex h-full min-h-0 flex-col">
      <Show
        when={info()}
        fallback={
          <p role="status" class="p-6 text-center text-[13px] text-v2-text-text-muted">
            {props.loaded() ? ctx.t("view.missing") : ctx.t("view.loading")}
          </p>
        }
      >
        {(current) => (
          <>
            <div
              data-slot="artifacts-toolbar"
              class="flex h-10 shrink-0 items-center gap-1 border-b border-v2-border-border-base px-2"
            >
              <Show when={props.onBack}>
                {(back) => (
                  <ToolbarButton icon="arrow-left" label={ctx.t("view.back")} onClick={back()} />
                )}
              </Show>
              <span class="min-w-0 flex-1 truncate px-1 text-[13px] [font-weight:530] text-v2-text-text-base">
                {current().title}
              </span>
              <Show when={local() && (versions.latest?.length ?? 0) > 1}>
                <Select
                  aria-label={ctx.t("view.version")}
                  options={versions.latest ?? []}
                  current={shown()}
                  label={(version) =>
                    version === current().version
                      ? ctx.t("view.latest", { version })
                      : ctx.t("view.older", { version })
                  }
                  onSelect={(version) => {
                    setPinned(version === null || version === current().version ? undefined : version)
                  }}
                  valueClass="text-[12px]"
                />
              </Show>
              <Show when={local()}>
                <ToolbarButton
                  icon="select-element"
                  label={commenting() ? ctx.t("view.commentStop") : ctx.t("view.comment")}
                  pressed={commenting()}
                  onClick={() => toggleCommenting()}
                />
              </Show>
              <Show when={openComments().length > 0}>
                <Button
                  size="small"
                  variant="ghost-muted"
                  aria-expanded={commentsOpen()}
                  onClick={() => setCommentsOpen((value) => !value)}
                >
                  {ctx.plural("view.comments", openComments().length)}
                </Button>
              </Show>
              <ToolbarButton
                icon="refresh"
                label={ctx.t("view.reload")}
                onClick={() => {
                  toggleCommenting(false)
                  setReloads((value) => value + 1)
                }}
              />
              <ToolbarButton
                icon={mode() === "page" ? "code" : "eye"}
                label={mode() === "page" ? ctx.t("view.source") : ctx.t("view.preview")}
                onClick={() => {
                  toggleCommenting(false)
                  setMode((value) => (value === "page" ? "source" : "page"))
                }}
              />
              <ToolbarButton
                icon={copied() ? "check" : "copy"}
                label={copied() ? ctx.t("view.copied") : ctx.t("view.copy")}
                onClick={() => void copy()}
              />
              <ToolbarButton icon="download" label={ctx.t("view.save")} onClick={() => void save()} />
              <ToolbarButton
                icon="square-arrow-top-right"
                label={ctx.t("view.openExternal")}
                onClick={() => {
                  const url = buildSrc(viewToken())

                  if (url) ctx.system.openExternal(url)
                }}
              />
              <ToolbarButton icon="trash" label={ctx.t("view.delete")} onClick={remove} />
            </div>

            <Show when={commenting()}>
              <div
                data-slot="artifacts-comment-banner"
                role="status"
                class="flex shrink-0 items-center gap-2 border-b border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-1.5 text-[12px] text-v2-text-text-muted"
              >
                <span class="min-w-0 flex-1">{ctx.t("view.commentHint")}</span>
                <Button size="small" variant="neutral" onClick={() => toggleCommenting(false)}>
                  {ctx.t("view.commentCancel")}
                </Button>
              </div>
            </Show>

            <Show when={picked()}>
              {(selection) => (
                <form
                  data-slot="artifacts-comment-form"
                  class="flex shrink-0 flex-col gap-2 border-b border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    submitComment()
                  }}
                >
                  <div class="flex items-center gap-2 text-[12px] text-v2-text-text-muted">
                    <Icon name="select-element" size="small" class="shrink-0" />
                    <span class="min-w-0 flex-1 truncate font-[family-name:var(--font-family-mono)] text-v2-text-text-base">
                      {(() => {
                        const target = selection().target

                        return target.kind === "element" ? target.selector || target.label : target.label
                      })()}
                    </span>
                    <span class="shrink-0">{ctx.t("view.commentVersion", { version: selection().version })}</span>
                  </div>
                  <Show when={selection().target.text}>
                    {(snippet) => (
                      <p class="truncate text-[12px] text-v2-text-text-muted">“{snippet()}”</p>
                    )}
                  </Show>
                  <textarea
                    ref={setCommentInput}
                    rows={2}
                    aria-label={ctx.t("view.comment")}
                    placeholder={ctx.t("view.commentPlaceholder")}
                    value={draft()}
                    class="w-full resize-none rounded-[6px] border border-v2-border-border-base bg-v2-background-bg-layer-02 px-2.5 py-1.5 text-[13px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-strong focus:outline-none"
                    onInput={(event) => setDraft(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault()
                        setPicked(undefined)

                        return
                      }

                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault()
                        submitComment()
                      }
                    }}
                  />
                  <div class="flex items-center justify-end gap-1.5">
                    <Button size="small" variant="neutral" type="button" onClick={() => setPicked(undefined)}>
                      {ctx.t("view.commentCancel")}
                    </Button>
                    <Button size="small" variant="contrast" type="submit" disabled={!draft().trim()}>
                      {ctx.t("view.commentAttach")}
                    </Button>
                  </div>
                </form>
              )}
            </Show>

            <Show when={openComments().length > 0 && commentsOpen()}>
              <ul
                data-slot="artifacts-comments"
                aria-label={ctx.plural("view.comments", openComments().length)}
                class="flex max-h-40 shrink-0 flex-col divide-y divide-v2-border-border-base overflow-y-auto border-b border-v2-border-border-base bg-v2-background-bg-layer-01"
              >
                <For each={openComments()}>
                  {(item) => {
                    const older = () => item.version !== current().version

                    return (
                      <li
                        data-slot="artifacts-comment-row"
                        data-older={older() ? "" : undefined}
                        class="flex items-start gap-2 px-3 py-2 text-[12px]"
                      >
                        <div class="min-w-0 flex-1">
                          <div class="flex flex-wrap items-center gap-1.5">
                            <span class="truncate font-[family-name:var(--font-family-mono)] text-v2-text-text-muted">
                              {item.target.kind === "element"
                                ? item.target.selector || item.target.label
                                : item.target.label}
                            </span>
                            <Show
                              when={older()}
                              fallback={
                                <span class="text-v2-text-text-faint">
                                  {ctx.t("view.commentVersion", { version: item.version })}
                                </span>
                              }
                            >
                              <button
                                type="button"
                                class="rounded-[4px] border border-v2-border-border-base px-1.5 py-0.5 text-[11px] text-v2-text-text-muted hover:text-v2-text-text-base"
                                onClick={() => setPinned(item.version)}
                              >
                                {ctx.t("view.commentOlder", { version: item.version })}
                              </button>
                            </Show>
                          </div>
                          <p class="mt-0.5 text-[13px] text-v2-text-text-base">{item.comment}</p>
                        </div>
                        <Button size="small" variant="neutral" onClick={() => props.onResolveComment(item.id)}>
                          {ctx.t("view.commentResolve")}
                        </Button>
                      </li>
                    )
                  }}
                </For>
              </ul>
            </Show>

            <Show when={pinned()}>
              {(version) => (
                <div class="flex shrink-0 items-center gap-2 border-b border-v2-border-border-base px-3 py-1.5 text-[12px] text-v2-text-text-muted">
                  <span class="min-w-0 flex-1">
                    {ctx.t("view.pinned", { version: version(), latest: current().version })}
                  </span>
                  <Button size="small" variant="neutral" onClick={() => void restore(version())}>
                    {ctx.t("view.restore")}
                  </Button>
                </div>
              )}
            </Show>

            <Show
              when={mode() === "page"}
              fallback={
                <pre
                  data-scrollable
                  class="min-h-0 flex-1 overflow-auto p-3 font-[family-name:var(--font-family-mono)] text-[12px] whitespace-pre-wrap text-v2-text-text-base"
                >
                  {source.latest ?? ""}
                </pre>
              }
            >
              <Show when={src()}>
                {(href) => (
                  <iframe
                    ref={setFrame}
                    class="block min-h-0 w-full flex-1 border-0 bg-white"
                    title={current().title}
                    src={href()}
                    // The page runs as an opaque origin (the server also sends `sandbox allow-scripts` for `src`): no app
                    // storage, cookies or credentialed requests reach it.
                    sandbox="allow-scripts allow-popups allow-forms allow-modals"
                    referrerPolicy="no-referrer"
                  />
                )}
              </Show>
            </Show>
          </>
        )}
      </Show>
    </div>
  )
}

function ToolbarButton(props: {
  icon:
    | "arrow-left"
    | "select-element"
    | "refresh"
    | "code"
    | "eye"
    | "check"
    | "copy"
    | "download"
    | "square-arrow-top-right"
    | "trash"
  label: string
  pressed?: boolean
  onClick: () => void
}) {
  return (
    <Tooltip placement="bottom" value={props.label}>
      <IconButton
        icon={<Icon name={props.icon} size="small" />}
        variant={props.pressed ? "neutral" : "ghost-muted"}
        aria-label={props.label}
        aria-pressed={props.pressed}
        onClick={() => props.onClick()}
      />
    </Tooltip>
  )
}

function DeleteDialog(props: { title: string; dialog: DialogHandle; onConfirm: () => void }) {
  const ctx = usePlugin<typeof ArtifactsDefinition>()

  return (
    <Dialog fit containerClass="!w-[min(calc(100vw_-_32px),420px)]">
      <DialogHeader closeLabel={ctx.t("common.close")}>
        <DialogTitleGroup title={ctx.t("delete.title")} />
      </DialogHeader>
      <DialogBody>
        <p class="px-6 pb-2 text-[13px] text-v2-text-text-base">{ctx.t("delete.description", { title: props.title })}</p>
      </DialogBody>
      <DialogFooter>
        <Button variant="neutral" onClick={() => props.dialog.close()}>
          {ctx.t("common.cancel")}
        </Button>
        <Button variant="danger" onClick={() => props.onConfirm()}>
          {ctx.t("delete.confirm")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

/** A file name from an artifact title: letters, digits and dashes. */
function fileName(title: string) {
  return (
    title
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "artifact"
  )
}
