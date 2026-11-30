import { describe, expect } from "bun:test"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { ForgeArtifactsPlugin } from "@opencode/core/plugin/forge-artifacts"
import { Skill } from "@opencode/core/skill"
import { SkillInstructions } from "@opencode/core/skill/instructions"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Document, Event, Info } from "@opencode/schema/config"
import { ConfigExperimental } from "@opencode/schema/config/experimental"
import { Effect, Layer, Stream } from "effect"
import { testEffect } from "../lib/effect"
import { readInitial } from "../lib/instructions"
import { host } from "./host"

const it = testEffect(Layer.empty)

const doc = (artifacts: boolean | undefined) =>
  new Document({
    type: "document",
    info: new Info({ experimental: new ConfigExperimental.Info({ artifacts }) }),
  })

const buildLayer = (read: () => Document[]) =>
  AppNodeBuilder.build(LayerNode.group([Bus.node, Config.node, Skill.node, SkillInstructions.node]), [
    Config.node.replace(
      Layer.succeed(
        Config.Service,
        Config.Service.of({
          entries: () => Effect.sync(read),
          changes: () => Stream.never,
        }),
      ),
    ),
  ])

describe("ForgeArtifactsPlugin.Plugin", () => {
  it.effect("registers the artifacts authoring skill only while experimental.artifacts is enabled", () =>
    Effect.gen(function* () {
      const current = { entries: [doc(undefined)] }

      yield* Effect.gen(function* () {
        const bus = yield* Bus.Service
        const skill = yield* Skill.Service
        const instructions = yield* SkillInstructions.Service

        yield* ForgeArtifactsPlugin.Plugin.effect(
          host({
            event: {
              subscribe: () => bus.subscribe([Event.Updated]),
            },
            skill: {
              list: () => Effect.die("unused skill.list"),
              transform: skill.transform,
              reload: skill.reload,
            },
          }),
        )

        // Default config (experimental.artifacts omitted) enables the skill.
        expect((yield* skill.get(ForgeArtifactsPlugin.SkillID))?.name).toBe(Skill.Name.make("Artifacts"))
        const loadedOn = yield* instructions.load([]).pipe(Effect.flatMap(readInitial))
        expect(loadedOn.text).toContain("<id>artifacts</id>")

        // Turning experimental.artifacts off withdraws the skill and its instructions entry.
        current.entries = [doc(false)]
        yield* bus.publish(Event.Updated, {})
        yield* Effect.yieldNow
        yield* Effect.yieldNow
        expect(yield* skill.get(ForgeArtifactsPlugin.SkillID)).toBeUndefined()
        const loadedOff = yield* instructions.load([]).pipe(Effect.flatMap(readInitial))
        expect(loadedOff.text).toBe("")

        // Re-enabling brings the skill back live.
        current.entries = [doc(true)]
        yield* bus.publish(Event.Updated, {})
        yield* Effect.yieldNow
        yield* Effect.yieldNow
        expect((yield* skill.get(ForgeArtifactsPlugin.SkillID))?.content).toBe(ForgeArtifactsPlugin.SkillContent)
      }).pipe(Effect.provide(buildLayer(() => current.entries)))
    }),
  )

  it.effect("ships three self-contained starter skeletons that follow the HTML artifact rules", () =>
    Effect.sync(() => {
      const blocks = Array.from(ForgeArtifactsPlugin.SkillContent.matchAll(/```html\n([\s\S]*?)```/g), (m) => m[1]!)
      expect(blocks).toHaveLength(3)

      for (const html of blocks) {
        expect(html.toLowerCase()).toContain("<!doctype html>")
        expect(html).toMatch(/<title>[^<]{2,60}<\/title>/)
        expect(html).toContain('<meta name="viewport"')
        expect(html).toContain("color-scheme: light dark")
        expect(html).toContain("@media (prefers-color-scheme: dark)")
        expect(html).toMatch(/body\s*\{[\s\S]*background:\s*var\(--bg\)/)
        expect(html).not.toMatch(/\blocalStorage\.|\bsessionStorage\.|\bindexedDB\.|\bdocument\.cookie\b/)
        expect(html).not.toContain("@latest")
      }
    }),
  )
})
