import { Button } from "@opencode/ui/button"
import { useI18n } from "@opencode/ui/context/i18n"
import { Icon } from "@opencode/ui/icon"
import { Show } from "solid-js"
import { useArtifacts } from "../context/artifacts"

export interface ArtifactCardProps {
  readonly id: string
  readonly title: string
  readonly version: number
  readonly action: "created" | "updated"
  readonly deleted?: boolean
  readonly onOpen?: (id: string, version: number) => void
}

export function ArtifactCard(props: ArtifactCardProps) {
  const i18n = useI18n()
  const artifacts = useArtifacts()
  const title = () => props.title.trim() || i18n.t("ui.tool.artifact.untitled")
  const status = () => (artifacts ? artifacts.status(props.id) : "unknown")
  const deleted = () => props.deleted ?? status() === "deleted"

  const open = () => {
    if (deleted()) return undefined

    if (props.onOpen) return props.onOpen

    if (status() === "unavailable") return undefined

    return artifacts?.open
  }

  const label = () =>
    props.action === "created" ? i18n.t("ui.tool.artifact.created") : i18n.t("ui.tool.artifact.updated")

  const version = () => i18n.t("ui.tool.artifact.version", { version: props.version })

  return (
    <div
      data-component="artifact-card"
      data-artifact-id={props.id}
      data-artifact-version={String(props.version)}
      data-action={props.action}
      data-deleted={deleted() ? "" : undefined}
    >
      <div data-slot="artifact-card-icon" aria-hidden="true">
        <Icon name="cube" size="small" />
      </div>
      <div data-slot="artifact-card-body">
        <span data-slot="artifact-card-title" title={title()}>
          {title()}
        </span>
        <span data-slot="artifact-card-meta">
          <span>{label()}</span>
          <span aria-hidden="true">·</span>
          <span>{version()}</span>
        </span>
      </div>
      <div data-slot="artifact-card-trailing">
        <Show
          when={!deleted()}
          fallback={<span data-slot="artifact-card-deleted">{i18n.t("ui.tool.artifact.deleted")}</span>}
        >
          <Show when={open()}>
            {(onOpen) => (
              <Button
                type="button"
                size="small"
                variant="neutral"
                aria-label={i18n.t("ui.tool.artifact.openLabel", { title: title(), version: props.version })}
                onClick={() => onOpen()(props.id, props.version)}
              >
                {i18n.t("ui.tool.artifact.open")}
              </Button>
            )}
          </Show>
        </Show>
      </div>
    </div>
  )
}
