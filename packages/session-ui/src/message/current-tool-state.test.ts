import { describe, expect, test } from "bun:test"
import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import {
  artifactToolCard,
  currentToolError,
  currentToolHasArtifactCard,
  currentToolInput,
  currentToolMetadata,
  currentToolOutput,
  executeArtifactCards,
} from "./current-tool-state"

const time = { created: 1 }

describe("current tool state", () => {
  test("decodes complete streaming input", () => {
    const tool = {
      type: "tool",
      id: "tool_streaming",
      name: "edit",
      state: { status: "streaming", input: '{"path":"src/session.ts"}' },
      time,
    } satisfies SessionMessageAssistantTool

    expect(currentToolInput(tool)).toEqual({ path: "src/session.ts" })
    expect(currentToolMetadata(tool)).toEqual({})
  })

  test("uses an empty input until streaming JSON is complete", () => {
    const tool = {
      type: "tool",
      id: "tool_partial",
      name: "edit",
      state: { status: "streaming", input: '{"path":' },
      time,
    } satisfies SessionMessageAssistantTool

    expect(currentToolInput(tool)).toEqual({})
  })

  test("preserves running input and metadata", () => {
    const input = { command: "bun test src/timeline" }
    const metadata = { background: true, output: "Running timeline tests..." }

    const tool = {
      type: "tool",
      id: "tool_running",
      name: "shell",
      state: { status: "running", input, metadata },
      time,
    } satisfies SessionMessageAssistantTool

    expect(currentToolInput(tool)).toBe(input)
    expect(currentToolMetadata(tool)).toBe(metadata)
    expect(currentToolOutput(tool)).toBe("Running timeline tests...")
  })

  test("reads completed text without converting file content", () => {
    const tool = {
      type: "tool",
      id: "tool_completed",
      name: "read",
      state: {
        status: "completed",
        input: { path: "src/session.ts" },
        content: [
          { type: "text", text: "first" },
          { type: "file", mime: "text/plain", uri: "file:///src/session.ts", name: "session.ts" },
          { type: "text", text: "second" },
        ],
        metadata: { loaded: ["src/session.ts"] },
      },
      time,
    } satisfies SessionMessageAssistantTool

    expect(currentToolOutput(tool)).toBe("first\nsecond")
    expect(currentToolMetadata(tool)).toBe(tool.state.metadata)
  })

  test("keeps structured errors at the current boundary", () => {
    const tool = {
      type: "tool",
      id: "tool_error",
      name: "shell",
      state: {
        status: "error",
        input: { command: "bun test" },
        error: { type: "ToolExecutionError", message: "Command failed" },
      },
      time,
    } satisfies SessionMessageAssistantTool

    expect(currentToolError(tool)).toBe("Command failed")
    expect(currentToolOutput(tool)).toBeUndefined()
  })

  test("extracts artifact cards for direct and execute create/update calls and ignores read/delete", () => {
    const created = {
      type: "tool",
      id: "tool_create",
      name: "opencode_artifact_create",
      state: {
        status: "completed",
        input: { title: "Explainer" },
        content: [{ type: "text", text: "Published Explainer (art_1 via local): /api/experimental/artifacts/art_1/view/" }],
        metadata: { display: { id: "art_1", title: "Explainer", version: 1 } },
      },
      time,
    } satisfies SessionMessageAssistantTool

    const read = {
      type: "tool",
      id: "tool_read",
      name: "opencode_artifact_read",
      state: {
        status: "completed",
        input: { id: "art_1" },
        content: [{ type: "text", text: "Explainer (art_1 · 1 files)" }],
        metadata: {},
      },
      time,
    } satisfies SessionMessageAssistantTool

    const removed = {
      type: "tool",
      id: "tool_delete",
      name: "opencode_artifact_delete",
      state: {
        status: "completed",
        input: { id: "art_1" },
        content: [{ type: "text", text: "Deleted art_1" }],
        metadata: {},
      },
      time,
    } satisfies SessionMessageAssistantTool

    const execute = {
      type: "tool",
      id: "tool_exec",
      name: "execute",
      state: {
        status: "completed",
        input: { code: "return await tools.opencode.artifact_update(...)" },
        content: [{ type: "text", text: "{}" }],
        metadata: {
          toolCalls: [
            {
              tool: "opencode.artifact_update",
              status: "completed",
              display: { id: "art_1", title: "Explainer v2", version: 2 },
            },
            {
              tool: "opencode.artifact_create",
              status: "error",
              display: { id: "art_fail", title: "Broken", version: 1 },
            },
          ],
        },
      },
      time,
    } satisfies SessionMessageAssistantTool

    expect(
      artifactToolCard({
        name: created.name,
        metadata: currentToolMetadata(created),
        output: currentToolOutput(created),
      }),
    ).toEqual({ id: "art_1", title: "Explainer", version: 1, action: "created" })

    expect(executeArtifactCards(currentToolMetadata(execute))).toEqual([
      { id: "art_1", title: "Explainer v2", version: 2, action: "updated" },
    ])

    expect(currentToolHasArtifactCard(created)).toBe(true)
    expect(currentToolHasArtifactCard(execute)).toBe(true)
    expect(currentToolHasArtifactCard(read)).toBe(false)
    expect(currentToolHasArtifactCard(removed)).toBe(false)
  })
})
