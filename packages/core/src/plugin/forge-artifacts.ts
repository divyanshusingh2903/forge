/// <reference path="../markdown.d.ts" />

export * as ForgeArtifactsPlugin from "./forge-artifacts.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import { Artifact } from "../artifact.js"
import { Config } from "../config.js"
import { ConfigEntryObserver } from "../config/plugin/entry-observer.js"
import { AbsolutePath } from "../schema.js"
import { Skill } from "../skill.js"
import artifactsContent from "./forge-artifacts/artifacts.md" with { type: "text" }

export const SkillID = Skill.ID.make("artifacts")
export const SkillContent = artifactsContent
export const SkillDescription =
  "Use when publishing or revising HTML artifacts in Forge (explainers, diagrams, ledgers, trackers, dashboards, interactive demos, or reports). Covers when to create an artifact vs. reply in chat, theming and narrow-width rules, sandbox storage limits, update workflow, and starter skeletons."

/**
 * Registers the built-in `artifacts` authoring skill while `experimental.artifacts` is enabled, and withdraws it
 * whenever configuration turns artifacts off.
 */
export const Plugin = define({
  id: "forge.artifacts",
  effect: Effect.fn(function* (ctx) {
    const config = yield* Config.Service
    const loaded = yield* ConfigEntryObserver.observe(config, ctx.event, ctx.skill.reload())

    yield* ctx.skill.transform((editor) => {
      if (!Artifact.enabledIn(loaded.entries)) return
      editor.add(
        Skill.Info.make({
          id: SkillID,
          name: Skill.Name.make("Artifacts"),
          description: SkillDescription,
          path: AbsolutePath.make("/builtin/artifacts.md"),
          content: SkillContent,
        }),
      )
    })
  }),
})
