import { createSignal, Show } from "solid-js"
import { Switch } from "@opencode/ui/switch"
import { showToast } from "@opencode/ui/toast"
import { createLatest, usePlugin } from "@opencode/plugin/gui"
import type ArtifactsDefinition from "./index"

/**
 * The Artifacts row of the host's General settings section, on by default. It turns `experimental.artifacts` on or off in the global
 * configuration of the app's own server (or the first server on the web), which every project then inherits unless
 * its own configuration says otherwise.
 */
export default function ArtifactsSettingsRow() {
  const ctx = usePlugin<typeof ArtifactsDefinition>()
  const servers = ctx.servers

  const server = () => {
    const all = servers.list().flatMap((id) => {
      const found = servers.get(id)

      return found?.connected ? [found] : []
    })

    return all.find((item) => item.builtin) ?? all[0]
  }

  // The global documents come before the first directory entry; the last one that names the flag wins.
  const stored = createLatest(
    () => server(),
    (current, signal) =>
      current.client.config.get({}, { signal }).then((entries) => {
        const boundary = entries.findIndex((entry) => entry.type === "directory")
        const global = boundary === -1 ? entries : entries.slice(0, boundary)

        return global
          .flatMap((entry) =>
            entry.type === "document" && entry.info.experimental?.artifacts !== undefined
              ? [entry.info.experimental.artifacts]
              : [],
          )
          .at(-1)
      }),
  )

  // The switch shows the user's choice at once; the stored value catches up after the write.
  const [chosen, setChosen] = createSignal<boolean>()
  // Forge turns artifacts on unless a configuration sets the flag to false.
  const enabled = () => chosen() ?? stored.latest ?? true

  const change = (checked: boolean) => {
    const current = server()

    if (!current) return
    setChosen(checked)
    void current.client.experimental.config.update({ experimental: { artifacts: checked } }).catch((cause: unknown) => {
      setChosen(undefined)
      showToast({
        variant: "error",
        title: ctx.t("common.requestFailed"),
        description: cause instanceof Error ? cause.message : String(cause),
      })
    })
  }

  return (
    <div data-component="settings-row">
      <div data-slot="settings-row-copy">
        <div data-slot="settings-row-title">{ctx.t("settings.title")}</div>
        <div data-slot="settings-row-description">
          <Show when={server()} fallback={ctx.t("settings.unavailable")}>
            {ctx.t("settings.description")}
          </Show>
        </div>
      </div>
      <div data-slot="settings-row-control">
        <div data-action="settings-artifacts">
          <Switch
            aria-label={ctx.t("settings.title")}
            checked={enabled()}
            disabled={!server()}
            onChange={change}
            hideLabel
          >
            {ctx.t("settings.title")}
          </Switch>
        </div>
      </div>
    </div>
  )
}
