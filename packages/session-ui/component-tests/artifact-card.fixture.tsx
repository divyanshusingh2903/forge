import { DialogProvider } from "@opencode/ui/context/dialog"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import { DataProvider } from "../src/context"
import { ArtifactsProvider, type ArtifactStatus } from "../src/context/artifacts"
import { ToolDisplay } from "../src/tools/tool-renderer"

export function mountArtifactTools() {
  const host = document.createElement("div")
  host.dataset.testid = "artifact-tools-fixture"
  host.style.cssText = "display: flex; flex-direction: column; gap: 12px; max-width: 600px; padding: 16px;"
  document.body.appendChild(host)

  render(() => {
    const [statuses, setStatuses] = createStore<Record<string, ArtifactStatus>>({
      art_direct: "available",
      art_codemode: "available",
    })

    const [opened, setOpened] = createStore<string[]>([])

    return (
      <DialogProvider>
        <DataProvider directory="/workspace" data={{ session: [], session_status: {}, session_diff: {} }}>
        <ArtifactsProvider
          status={(id) => statuses[id] ?? "deleted"}
          onOpen={(id, version) => setOpened(opened.length, `${id}@${version ?? "latest"}`)}
        >
          <output data-testid="opened-log">{opened.join(",")}</output>
          <button type="button" data-testid="delete-direct" onClick={() => setStatuses("art_direct", "deleted")}>
            Delete direct artifact
          </button>
          <button type="button" data-testid="delete-codemode" onClick={() => setStatuses("art_codemode", "deleted")}>
            Delete codemode artifact
          </button>

          <ToolDisplay
            id="part_direct_create"
            tool="opencode_artifact_create"
            input={{ title: "Sales Report", files: { "index.html": "<h1>v1</h1>" } }}
            metadata={{
              display: {
                id: "art_direct",
                title: "Sales Report",
                version: 1,
                provider: "local",
                url: "/api/experimental/artifacts/art_direct/view/",
              },
            }}
            output="Published Sales Report (art_direct via local): /api/experimental/artifacts/art_direct/view/"
            status="completed"
          />

          <ToolDisplay
            id="part_direct_update"
            tool="opencode_artifact_update"
            input={{ id: "art_direct", title: "Sales Report", files: { "index.html": "<h1>v2</h1>" } }}
            metadata={{
              display: {
                id: "art_direct",
                title: "Sales Report",
                version: 2,
                provider: "local",
                url: "/api/experimental/artifacts/art_direct/view/",
              },
            }}
            output="Updated Sales Report (art_direct): /api/experimental/artifacts/art_direct/view/"
            status="completed"
          />

          <ToolDisplay
            id="part_codemode"
            tool="execute"
            input={{ code: "await tools.opencode.artifact_create(...); await tools.opencode.artifact_update(...)" }}
            metadata={{
              toolCalls: [
                {
                  tool: "opencode.artifact_create",
                  status: "completed",
                  input: { title: "Chart" },
                  display: {
                    id: "art_codemode",
                    title: "Chart",
                    version: 1,
                    provider: "local",
                    url: "/api/experimental/artifacts/art_codemode/view/",
                  },
                },
                {
                  tool: "opencode.artifact_update",
                  status: "completed",
                  input: { id: "art_codemode", title: "Chart Revised" },
                  display: {
                    id: "art_codemode",
                    title: "Chart Revised",
                    version: 2,
                    provider: "local",
                    url: "/api/experimental/artifacts/art_codemode/view/",
                  },
                },
              ],
            }}
            output='{"id":"art_codemode","version":2}'
            status="completed"
          />

          <ToolDisplay
            id="part_failed_update"
            tool="opencode_artifact_update"
            input={{ id: "art_missing", files: { "index.html": "<h1>bad</h1>" } }}
            metadata={{}}
            error="Artifact not found: art_missing"
            status="error"
          />

          <ToolDisplay
            id="part_read"
            tool="opencode_artifact_read"
            input={{ id: "art_direct" }}
            metadata={{}}
            output="Sales Report (art_direct · 1 files)"
            status="completed"
          />

          <ToolDisplay
            id="part_delete"
            tool="opencode_artifact_delete"
            input={{ id: "art_direct" }}
            metadata={{}}
            output="Deleted art_direct"
            status="completed"
          />
        </ArtifactsProvider>
        </DataProvider>
      </DialogProvider>
    )
  }, host)
}
