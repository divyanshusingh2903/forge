import { ArtifactCard } from "./artifact-card"

const docs = `### Overview
Compact transcript card for created and updated artifacts.

### Behavior
- Shows the artifact title, action label (Created or Updated), version, and an Open button.
- When the artifact is deleted later, shows a Deleted label and omits the Open button.
`

export default {
  title: "OpenCode/Tools/Artifact card",
  id: "components-artifact-card",
  component: ArtifactCard,
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component: docs,
      },
    },
  },
  args: {
    id: "art_explainer",
    title: "Interactive Explainer",
    version: 1,
    action: "created" as const,
    deleted: false,
  },
  render: (props: { id: string; title: string; version: number; action: "created" | "updated"; deleted?: boolean }) => (
    <div style={{ "max-width": "560px" }}>
      <ArtifactCard
        id={props.id}
        title={props.title}
        version={props.version}
        action={props.action}
        deleted={props.deleted}
        onOpen={() => undefined}
      />
    </div>
  ),
}

export const Created = {}

export const Updated = {
  args: {
    id: "art_explainer",
    title: "Interactive Explainer",
    version: 2,
    action: "updated" as const,
    deleted: false,
  },
}

export const Deleted = {
  args: {
    id: "art_explainer",
    title: "Interactive Explainer",
    version: 1,
    action: "created" as const,
    deleted: true,
  },
}

export const All = {
  render: () => (
    <div style={{ display: "flex", "flex-direction": "column", gap: "10px", "max-width": "560px" }}>
      <ArtifactCard
        id="art_explainer"
        title="Interactive Explainer"
        version={1}
        action="created"
        onOpen={() => undefined}
      />
      <ArtifactCard
        id="art_explainer"
        title="Interactive Explainer"
        version={2}
        action="updated"
        onOpen={() => undefined}
      />
      <ArtifactCard
        id="art_removed"
        title="Deleted Scratchpad"
        version={3}
        action="updated"
        deleted
        onOpen={() => undefined}
      />
      <ArtifactCard
        id="art_long"
        title="Quarterly Architecture Latency Comparison Across Production Regions With Very Long Title"
        version={4}
        action="updated"
        onOpen={() => undefined}
      />
    </div>
  ),
}
