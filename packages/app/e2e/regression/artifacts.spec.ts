import { expect, test } from "@playwright/test"
import type { ArtifactID, OpenCodeEvent, SessionID, SessionMessageInfo } from "@opencode/client/promise"
import { REMOTE_SERVER, pageMessagesFrom, project, provider, seed, session, sessionHref } from "../utils/app"
import { mockOpenCodeServer, type MockArtifact } from "../utils/mock-server"
import { onMac } from "../utils/platform"
import { APP_READY_TIMEOUT, expectSessionTitle } from "../utils/waits"
import { openSession } from "../utils/workspace"

function artifactHtml(heading: string, probe = false) {
  const script = probe
    ? `<script>
const check = (fn) => { try { fn(); return "allowed"; } catch { return "blocked"; } };
const storage = check(() => window.localStorage.getItem("x"));
const cookie = check(() => { document.cookie = "a=1"; if (!document.cookie.includes("a=1")) throw new Error("blocked"); });
const parentDoc = check(() => window.parent.document.title);
document.getElementById("sandbox").textContent = "storage=" + storage + " cookie=" + cookie + " parent=" + parentDoc;
</script>`
    : ""

  return `<!doctype html><html><body><h1>${heading}</h1><p id="sandbox"></p>${script}</body></html>`
}

function artifactEvent(
  type: "artifact.item.created" | "artifact.item.updated",
  item: MockArtifact,
): OpenCodeEvent {
  const latest = item.versions.at(-1)!
  const created = item.created ?? item.versions[0]?.created ?? 1_700_000_000_000
  const updated = item.updated ?? latest.created ?? created

  return {
    id: `evt_${item.id}_v${latest.version}`,
    type,
    created: updated,
    data: {
      artifact: {
        // SAFETY: test fixture IDs follow the server's prefixed ID format.
        id: item.id as ArtifactID,
        provider: item.provider ?? "local",
        // SAFETY: test fixture session IDs follow the server's prefixed ID format.
        sessionID: item.sessionID as SessionID,
        title: latest.title,
        entry: latest.entry,
        url: `/api/experimental/artifacts/${encodeURIComponent(item.id)}/view/`,
        version: latest.version,
        time: { created, updated },
      },
    },
  }
}

test("publishes live, renders in a sandboxed iframe, switches and restores versions, reopens closed tabs, and deletes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const items: MockArtifact[] = []

  const workspace = await openSession(page, {
    name: "Artifacts",
    artifacts: { items },
    seed: { panes: { ses_artifacts: { review: true } } },
  })

  const panel = page.locator("#review-panel")
  await panel.getByRole("button", { name: /^Artifacts/ }).click()
  await expect(panel.getByRole("tab", { name: "Artifacts", exact: true })).toHaveAttribute("aria-selected", "true")
  await expect(panel.getByText("No artifacts in this session", { exact: true })).toBeVisible()

  // Publishing a new artifact updates the list live without reloading the app.
  const explainer: MockArtifact = {
    id: "art_explainer",
    sessionID: workspace.session.id,
    title: "Explainer",
    created: 1_700_000_001_000,
    updated: 1_700_000_001_000,
    versions: [
      {
        version: 1,
        title: "Explainer",
        entry: "index.html",
        files: { "index.html": artifactHtml("Version 1", true) },
        created: 1_700_000_001_000,
      },
    ],
  }

  items.push(explainer)
  await workspace.push([artifactEvent("artifact.item.created", explainer)])

  const row = panel.getByRole("button", { name: "Open Explainer", exact: true })
  await expect(row).toBeVisible()
  await expect(row).toContainText("v1")
  await row.click()

  const artifactTab = panel.getByRole("tab", { name: "Explainer", exact: true })
  await expect(artifactTab).toHaveAttribute("aria-selected", "true")

  const iframe = panel.locator('iframe[title="Explainer"]')
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-popups allow-forms allow-modals")
  await expect(iframe).toHaveAttribute("referrerpolicy", "no-referrer")

  // Scripts run inside the opaque sandbox while app storage, cookies and parent document stay blocked.
  const frame = panel.frameLocator('iframe[title="Explainer"]')
  await expect(frame.getByRole("heading", { name: "Version 1" })).toBeVisible()
  await expect(frame.locator("#sandbox")).toHaveText("storage=blocked cookie=blocked parent=blocked")

  // Republishing updates the open tab in place without changing the selected tab.
  explainer.versions.push({
    version: 2,
    title: "Explainer",
    entry: "index.html",
    files: { "index.html": artifactHtml("Version 2") },
    created: 1_700_000_002_000,
  })
  explainer.updated = 1_700_000_002_000
  await workspace.push([artifactEvent("artifact.item.updated", explainer)])

  await expect(artifactTab).toHaveAttribute("aria-selected", "true")
  await expect(frame.getByRole("heading", { name: "Version 2" })).toBeVisible()

  // Choosing version 1 pins it and shows the restore banner; source view shows its HTML.
  const versionPicker = panel.getByRole("button", { name: "Version" })
  await expect(versionPicker).toContainText("v2 (latest)")
  await versionPicker.click()
  await page.getByRole("option", { name: "v1", exact: true }).click()

  await expect(panel.getByText("You are viewing version 1. The latest is version 2.", { exact: true })).toBeVisible()
  await expect(frame.getByRole("heading", { name: "Version 1" })).toBeVisible()

  await panel.getByRole("button", { name: "View source", exact: true }).click()
  await expect(panel.locator("pre")).toContainText("<h1>Version 1</h1>")
  await panel.getByRole("button", { name: "View page", exact: true }).click()
  await expect(frame.getByRole("heading", { name: "Version 1" })).toBeVisible()

  // Restoring publishes version 1's files as version 3 and unpins back to latest.
  await panel.getByRole("button", { name: "Restore this version", exact: true }).click()
  await expect(panel.getByText("You are viewing version 1.", { exact: false })).toHaveCount(0)
  await expect(versionPicker).toContainText("v3 (latest)")
  await expect(frame.getByRole("heading", { name: "Version 1" })).toBeVisible()

  // Closing the artifact tab and pressing Cmd/Ctrl+Shift+T reopens it like other side tabs.
  const mod = (await onMac(page)) ? "Meta" : "Control"
  await artifactTab.locator("..").getByRole("button", { name: "Close tab" }).click()
  await expect(artifactTab).toHaveCount(0)
  await panel.focus()
  await page.keyboard.press(`${mod}+Shift+T`)
  await expect(artifactTab).toHaveAttribute("aria-selected", "true")
  await expect(frame.getByRole("heading", { name: "Version 1" })).toBeVisible()

  // Deleting removes the artifact, closes its tab, and empties the list.
  await panel.getByRole("button", { name: "Delete artifact", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByText("Delete this artifact?", { exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "Delete", exact: true }).click()

  await expect(artifactTab).toHaveCount(0)
  await expect(panel.getByText("No artifacts in this session", { exact: true })).toBeVisible()
})

test("settings switch turns artifacts off and hides the panel, then turns them back on", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })

  const items: MockArtifact[] = [
    {
      id: "art_toggle",
      sessionID: "ses_artifactsettings",
      title: "Toggle Demo",
      versions: [
        {
          version: 1,
          title: "Toggle Demo",
          entry: "index.html",
          files: { "index.html": artifactHtml("Toggle Demo") },
        },
      ],
    },
  ]

  await openSession(page, {
    name: "ArtifactSettings",
    artifacts: { items },
    seed: { panes: { ses_artifactsettings: { review: true } } },
  })

  const panel = page.locator("#review-panel")
  await panel.getByRole("button", { name: /^Artifacts/ }).click()
  await expect(panel.getByRole("button", { name: "Open Toggle Demo", exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Settings", exact: true }).click()
  const toggle = page.getByRole("switch", { name: "Artifacts", exact: true })
  const toggleControl = page.locator('[data-action="settings-artifacts"] [data-slot="switch-control"]')
  await expect(toggle).toBeChecked()

  const disableRequest = page.waitForRequest(
    (request) => request.method() === "PATCH" && new URL(request.url()).pathname === "/api/experimental/config",
  )

  await toggleControl.click()
  expect((await disableRequest).postDataJSON()).toEqual({ experimental: { artifacts: false } })
  await expect(toggle).not.toBeChecked()

  await page.getByRole("button", { name: "Back to app", exact: true }).click()

  // With artifacts off, the Artifacts tab and launcher stay hidden.
  await expect(panel.getByRole("tab", { name: "Artifacts", exact: true })).toHaveCount(0)
  const regionToggle = page.getByRole("button", { name: "Toggle review", exact: true })

  if ((await regionToggle.getAttribute("aria-expanded")) === "false") await regionToggle.click()
  await expect(panel.getByRole("button", { name: /^Artifacts/ })).toHaveCount(0)

  // Turning the switch back on restores the Artifacts launcher.
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await expect(toggle).not.toBeChecked()

  const enableRequest = page.waitForRequest(
    (request) => request.method() === "PATCH" && new URL(request.url()).pathname === "/api/experimental/config",
  )

  await toggleControl.click()
  expect((await enableRequest).postDataJSON()).toEqual({ experimental: { artifacts: true } })
  await expect(toggle).toBeChecked()

  await page.getByRole("button", { name: "Back to app", exact: true }).click()
  await expect(panel.getByRole("tab", { name: "Artifacts", exact: true })).toHaveAttribute("aria-selected", "true")
  await expect(panel.getByRole("button", { name: "Open Toggle Demo", exact: true })).toBeVisible()
})

test("narrow screen opens an artifact in place with a back button", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openSession(page, {
    name: "ArtifactMobile",
    artifacts: {
      items: [
        {
          id: "art_mobile",
          sessionID: "ses_artifactmobile",
          title: "Mobile Demo",
          versions: [
            {
              version: 1,
              title: "Mobile Demo",
              entry: "index.html",
              files: { "index.html": artifactHtml("Mobile Demo") },
            },
          ],
        },
      ],
    },
  })

  await page
    .getByRole("tablist", { name: "Session view", exact: true })
    .getByRole("tab", { name: "Artifacts", exact: true })
    .click()

  await page.getByRole("button", { name: "Open Mobile Demo", exact: true }).click()
  const frame = page.frameLocator('iframe[title="Mobile Demo"]')
  await expect(frame.getByRole("heading", { name: "Mobile Demo" })).toBeVisible()

  await page.getByRole("button", { name: "Back to artifacts", exact: true }).click()
  await expect(page.getByText("1 artifact", { exact: true })).toBeVisible()
})

test("password-protected server renders multi-file artifacts and pinned versions via scoped view tokens", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const directory = "/remote/protected-artifacts"
  const sessionID = "ses_protected_artifacts"
  const password = "secret-password"

  const bundle: MockArtifact = {
    id: "art_bundle",
    sessionID,
    title: "Multi-file App",
    versions: [
      {
        version: 1,
        title: "Multi-file App",
        entry: "index.html",
        files: {
          "index.html": '<!doctype html><html><body><p id="out"></p><script src="assets/app.js"></script></body></html>',
          "assets/app.js": 'document.getElementById("out").textContent = "loaded-from-js:v1";',
        },
      },
      {
        version: 2,
        title: "Multi-file App",
        entry: "index.html",
        files: {
          "index.html": '<!doctype html><html><body><p id="out"></p><script src="assets/app.js"></script></body></html>',
          "assets/app.js": 'document.getElementById("out").textContent = "loaded-from-js:v2";',
        },
      },
    ],
  }

  await mockOpenCodeServer(page, {
    server: REMOTE_SERVER,
    directory,
    project: project({ id: "proj_protected", directory, name: "Protected" }),
    provider: provider(),
    sessions: [session({ id: sessionID, directory, projectID: "proj_protected", title: "Protected" })],
    pageMessages: () => ({ items: [] }),
    password,
    artifacts: { items: [bundle] },
  })

  await seed(page, {
    panes: { [sessionID]: { review: true } },
    storage: {
      "opencode.global.dat:server": {
        list: [{ type: "http", displayName: "Protected", http: { url: REMOTE_SERVER, password } }],
      },
    },
  })

  await page.goto(sessionHref(sessionID, REMOTE_SERVER))
  await expectSessionTitle(page, "Protected")
  await expect(page.locator('[data-component="composer-editor"]')).toBeEditable({ timeout: APP_READY_TIMEOUT })

  await page.getByRole("button", { name: "Toggle review", exact: true }).click()
  const panel = page.locator("#review-panel")
  await panel.getByRole("button", { name: /^Artifacts/ }).click()
  await panel.getByRole("button", { name: "Open Multi-file App", exact: true }).click()

  const iframe = panel.locator('iframe[title="Multi-file App"]')
  await expect(iframe).toHaveAttribute("src", /\/api\/experimental\/artifacts\/art_bundle\/view\/t\/tok_art_bundle_1\//)

  const frame = panel.frameLocator('iframe[title="Multi-file App"]')
  await expect(frame.locator("#out")).toHaveText("loaded-from-js:v2")

  // Switching to version 1 serves its own relative assets through the tokenized version view path.
  await panel.getByRole("button", { name: "Version" }).click()
  await page.getByRole("option", { name: "v1", exact: true }).click()
  await expect(iframe).toHaveAttribute(
    "src",
    /\/api\/experimental\/artifacts\/art_bundle\/versions\/1\/view\/t\/tok_art_bundle_1\//,
  )
  await expect(frame.locator("#out")).toHaveText("loaded-from-js:v1")
})

test("transcript cards and markdown view links open artifacts at their version and update live when deleted", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const sessionID = "ses_artifactcards"
  const artifactID = "art_cards"

  const items: MockArtifact[] = [
    {
      id: artifactID,
      sessionID,
      title: "Interactive Chart",
      created: 1_700_000_001_000,
      updated: 1_700_000_002_000,
      versions: [
        {
          version: 1,
          title: "Interactive Chart",
          entry: "index.html",
          files: { "index.html": artifactHtml("Chart Version 1") },
          created: 1_700_000_001_000,
        },
        {
          version: 2,
          title: "Interactive Chart",
          entry: "index.html",
          files: { "index.html": artifactHtml("Chart Version 2") },
          created: 1_700_000_002_000,
        },
      ],
    },
  ]

  const messages: SessionMessageInfo[] = [
    { id: "msg_user_cards", type: "user", time: { created: 1_700_000_000_000 }, text: "Build an interactive chart" },
    {
      id: "msg_assistant_cards",
      type: "assistant",
      agent: "build",
      model: { id: "claude-opus-4-6", providerID: "opencode" },
      time: { created: 1_700_000_001_000, completed: 1_700_000_003_000 },
      content: [
        {
          type: "tool",
          id: "part_create_exec",
          name: "execute",
          time: { created: 1_700_000_001_000, completed: 1_700_000_001_500 },
          state: {
            status: "completed",
            input: { code: "return await tools.opencode.artifact_create(...)" },
            content: [{ type: "text", text: JSON.stringify({ id: artifactID, title: "Interactive Chart", version: 1 }) }],
            metadata: {
              toolCalls: [
                {
                  tool: "opencode.artifact_create",
                  status: "completed",
                  input: { title: "Interactive Chart" },
                  display: {
                    id: artifactID,
                    title: "Interactive Chart",
                    version: 1,
                    provider: "local",
                    url: `/api/experimental/artifacts/${artifactID}/view/`,
                  },
                },
              ],
            },
          },
        },
        {
          type: "tool",
          id: "part_update_exec",
          name: "execute",
          time: { created: 1_700_000_002_000, completed: 1_700_000_002_500 },
          state: {
            status: "completed",
            input: { code: "return await tools.opencode.artifact_update(...)" },
            content: [{ type: "text", text: JSON.stringify({ id: artifactID, title: "Interactive Chart", version: 2 }) }],
            metadata: {
              toolCalls: [
                {
                  tool: "opencode.artifact_update",
                  status: "completed",
                  input: { id: artifactID, title: "Interactive Chart" },
                  display: {
                    id: artifactID,
                    title: "Interactive Chart",
                    version: 2,
                    provider: "local",
                    url: `/api/experimental/artifacts/${artifactID}/view/`,
                  },
                },
              ],
            },
          },
        },
        {
          type: "text",
          text: `Open [latest chart](/api/experimental/artifacts/${artifactID}/view/) or [first draft](/api/experimental/artifacts/${artifactID}/versions/1/view/).`,
        },
      ],
    },
  ]

  await openSession(page, {
    name: "ArtifactCards",
    artifacts: { items },
    pageMessages: pageMessagesFrom({ [sessionID]: messages }),
  })

  const cards = page.locator('[data-component="artifact-card"]')
  await expect(cards).toHaveCount(2)
  await expect(cards.nth(0)).toContainText("Interactive Chart")
  await expect(cards.nth(0)).toContainText("Created")
  await expect(cards.nth(0)).toContainText("v1")
  await expect(cards.nth(1)).toContainText("Interactive Chart")
  await expect(cards.nth(1)).toContainText("Updated")
  await expect(cards.nth(1)).toContainText("v2")

  // Clicking Open on the v1 card opens the artifact tab pinned to version 1.
  await cards.nth(0).getByRole("button", { name: "Open Interactive Chart (v1)" }).click()
  const panel = page.locator("#review-panel")
  const artifactTab = panel.getByRole("tab", { name: "Interactive Chart", exact: true })
  await expect(artifactTab).toHaveAttribute("aria-selected", "true")
  await expect(panel.getByText("You are viewing version 1. The latest is version 2.", { exact: true })).toBeVisible()
  const frame = panel.frameLocator('iframe[title="Interactive Chart"]')
  await expect(frame.getByRole("heading", { name: "Chart Version 1" })).toBeVisible()

  // Clicking Open on the v2 card switches the same tab to version 2 (latest).
  await cards.nth(1).getByRole("button", { name: "Open Interactive Chart (v2)" }).click()
  await expect(panel.getByText("You are viewing version 1.", { exact: false })).toHaveCount(0)
  await expect(frame.getByRole("heading", { name: "Chart Version 2" })).toBeVisible()

  // Links to artifact view routes open the same tab at the linked version via LinkHandler.
  await page.getByRole("link", { name: "first draft", exact: true }).click()
  await expect(panel.getByText("You are viewing version 1. The latest is version 2.", { exact: true })).toBeVisible()
  await expect(frame.getByRole("heading", { name: "Chart Version 1" })).toBeVisible()

  await page.getByRole("link", { name: "latest chart", exact: true }).click()
  await expect(panel.getByText("You are viewing version 1.", { exact: false })).toHaveCount(0)
  await expect(frame.getByRole("heading", { name: "Chart Version 2" })).toBeVisible()

  // Deleting the artifact flips both transcript cards to Deleted and removes their Open actions.
  await panel.getByRole("button", { name: "Delete artifact", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "Delete", exact: true }).click()

  await expect(artifactTab).toHaveCount(0)
  await expect(cards.nth(0)).toHaveAttribute("data-deleted", "")
  await expect(cards.nth(0)).toContainText("Deleted")
  await expect(cards.nth(0).getByRole("button")).toHaveCount(0)
  await expect(cards.nth(1)).toHaveAttribute("data-deleted", "")
  await expect(cards.nth(1)).toContainText("Deleted")
  await expect(cards.nth(1).getByRole("button")).toHaveCount(0)
})

test("ledger artifact persists rows via window.forge.data across reload and republish, receives live agent updates, and rejects invalid frames", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const artifactID = "art_ledger"

  const ledgerHtml = (banner: string) => `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Ledger</title></head>
<body>
  <h1>${banner}</h1>
  <form id="f">
    <input id="label" placeholder="Item" />
    <button type="submit">Add</button>
  </form>
  <button id="probe-cross" type="button">Probe cross</button>
  <p id="probe-out"></p>
  <ul id="rows"></ul>
  <script>
    const rowsEl = document.getElementById("rows");
    const docs = new Map();
    const render = () => {
      rowsEl.innerHTML = "";
      for (const doc of docs.values()) {
        const li = document.createElement("li");
        li.textContent = doc.value.label;
        rowsEl.appendChild(li);
      }
    };
    const load = async () => {
      const list = await window.forge.data.list("entries");
      docs.clear();
      for (const doc of list) docs.set(doc.id, doc);
      render();
    };
    window.forge.data.subscribe("entries", (ev) => {
      if (ev.action === "delete") docs.delete(ev.docID);
      else if (ev.document) docs.set(ev.docID, ev.document);
      render();
    });
    document.getElementById("f").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("label");
      const saved = await window.forge.data.set("entries", { label: input.value });
      docs.set(saved.id, saved);
      input.value = "";
      render();
    });
    document.getElementById("probe-cross").addEventListener("click", () => {
      const onReply = (ev) => {
        if (ev.data && ev.data.channel === "forge.artifact.data" && ev.data.requestID === "forged_req") {
          window.removeEventListener("message", onReply);
          document.getElementById("probe-out").textContent = ev.data.ok ? "allowed" : ev.data.error;
        }
      };
      window.addEventListener("message", onReply);
      window.parent.postMessage({
        channel: "forge.artifact.data",
        kind: "request",
        requestID: "forged_req",
        artifactID: "art_other",
        op: "list",
        collection: "entries",
      }, "*");
    });
    void load();
  </script>
</body>
</html>`

  const ledger: MockArtifact = {
    id: artifactID,
    sessionID: "ses_artifactdata",
    title: "Ledger",
    created: 1_700_000_001_000,
    updated: 1_700_000_001_000,
    versions: [
      {
        version: 1,
        title: "Ledger",
        entry: "index.html",
        files: { "index.html": ledgerHtml("Ledger v1") },
        created: 1_700_000_001_000,
      },
    ],
  }

  const workspace = await openSession(page, {
    name: "ArtifactData",
    artifacts: { items: [ledger] },
    seed: { panes: { ses_artifactdata: { review: true } } },
  })

  const panel = page.locator("#review-panel")
  await panel.getByRole("button", { name: /^Artifacts/ }).click()
  await panel.getByRole("button", { name: "Open Ledger", exact: true }).click()

  const frame = panel.frameLocator('iframe[title="Ledger"]')
  await expect(frame.getByRole("heading", { name: "Ledger v1" })).toBeVisible()

  // Adding a row from the iframe persists via window.forge.data.set.
  await frame.locator("#label").fill("Office coffee")
  await frame.getByRole("button", { name: "Add", exact: true }).click()
  await expect(frame.locator("#rows li")).toHaveText(["Office coffee"])

  // Reloading the iframe keeps the persisted row.
  await panel.getByRole("button", { name: "Reload", exact: true }).click()
  await expect(frame.locator("#rows li")).toHaveText(["Office coffee"])

  // Republishing the page (v2) keeps the persisted row.
  ledger.versions.push({
    version: 2,
    title: "Ledger",
    entry: "index.html",
    files: { "index.html": ledgerHtml("Ledger v2") },
    created: 1_700_000_002_000,
  })
  ledger.updated = 1_700_000_002_000
  await workspace.push([artifactEvent("artifact.item.updated", ledger)])
  await expect(frame.getByRole("heading", { name: "Ledger v2" })).toBeVisible()
  await expect(frame.locator("#rows li")).toHaveText(["Office coffee"])

  // A live agent write (artifact.data.changed) appears in the open frame without reloading.
  await workspace.push([
    {
      id: "evt_agent_data_1",
      type: "artifact.data.changed",
      created: 1_700_000_003_000,
      data: {
        // SAFETY: test fixture ID matches the Artifact.ID brand format.
        artifactID: artifactID as ArtifactID,
        // SAFETY: test fixture ID matches the Session.ID brand format.
        sessionID: workspace.session.id as SessionID,
        collection: "entries",
        docID: "agent_row_1",
        action: "set",
        document: {
          id: "agent_row_1",
          collection: "entries",
          value: { label: "Added by agent" },
          time: { created: 1_700_000_003_000, updated: 1_700_000_003_000 },
        },
      },
    },
  ])
  await expect(frame.locator("#rows li")).toHaveText(["Office coffee", "Added by agent"])

  // A frame attempting to read another artifact's store is rejected by the bridge.
  await frame.locator("#probe-cross").click()
  await expect(frame.locator("#probe-out")).toHaveText("Artifact ID mismatch")
})

test("comment mode picks elements with keyboard without breaking page scripts, attaches a revision prompt, tracks older-version comments, and resolves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const artifactID = "art_comment"
  const prompts: string[] = []

  const commentPageHtml = (heading: string) => `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Demo</title></head>
<body>
  <h1 id="hero">${heading}</h1>
  <button id="counter" type="button">Clicks: 0</button>
  <script>
    let count = 0;
    const btn = document.getElementById("counter");
    btn.addEventListener("click", () => {
      count += 1;
      btn.textContent = "Clicks: " + count;
    });
  </script>
</body>
</html>`

  const demo: MockArtifact = {
    id: artifactID,
    sessionID: "ses_artifactcomment",
    title: "Demo",
    created: 1_700_000_001_000,
    updated: 1_700_000_001_000,
    versions: [
      {
        version: 1,
        title: "Demo",
        entry: "index.html",
        files: { "index.html": commentPageHtml("Hero v1") },
        created: 1_700_000_001_000,
      },
    ],
  }

  const workspace = await openSession(page, {
    name: "ArtifactComment",
    artifacts: { items: [demo] },
    seed: { panes: { ses_artifactcomment: { review: true } } },
    onPrompt: (input) => {
      prompts.push(JSON.stringify(input))
    },
  })

  const panel = page.locator("#review-panel")
  await panel.getByRole("button", { name: /^Artifacts/ }).click()
  await panel.getByRole("button", { name: "Open Demo", exact: true }).click()

  const frame = panel.frameLocator('iframe[title="Demo"]')
  await expect(frame.getByRole("heading", { name: "Hero v1" })).toBeVisible()

  // Turn on Comment mode and pick the second element (#counter) using keyboard only (ArrowDown + Enter).
  await panel.getByRole("button", { name: "Comment on artifact", exact: true }).click()
  await expect(panel.locator('[data-slot="artifacts-comment-banner"]')).toBeVisible()
  await expect(frame.locator('[data-forge-picker="1"]').first()).toBeVisible()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")

  // Picking #counter must NOT have triggered the page's own click handler.
  await expect(frame.locator("#counter")).toHaveText("Clicks: 0")

  // Comment form opens with the picked selector and submits with Enter.
  const form = panel.locator('[data-slot="artifacts-comment-form"]')
  await expect(form).toBeVisible()
  await expect(form).toContainText("#counter")
  await expect(form).toContainText("v1")
  const textarea = form.getByRole("textbox", { name: "Comment on artifact" })
  await expect(textarea).toBeFocused()
  await textarea.fill("Make this button larger")
  await textarea.press("Enter")

  // Open comment is recorded on v1, and the page's own click script still works normally afterwards.
  const commentList = panel.locator('[data-slot="artifacts-comments"]')
  await expect(commentList).toContainText("#counter")
  await expect(commentList).toContainText("Make this button larger")
  await expect(commentList).toContainText("v1")

  await frame.locator("#counter").click()
  await expect(frame.locator("#counter")).toHaveText("Clicks: 1")

  // Sending the prompt delivers the attached note naming artifact ID, version, selector, and quoted element text.
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await expect.poll(() => prompts.length).toBe(1)
  expect(prompts[0]).toContain(artifactID)
  expect(prompts[0]).toContain("version 1")
  expect(prompts[0]).toContain("#counter")
  expect(prompts[0]).toContain("Clicks: 0")
  expect(prompts[0]).toContain("Make this button larger")

  // After the agent republishes v2, the open comment stays on v1 (marked as older) and can be resolved.
  demo.versions.push({
    version: 2,
    title: "Demo",
    entry: "index.html",
    files: { "index.html": commentPageHtml("Hero v2") },
    created: 1_700_000_002_000,
  })
  demo.updated = 1_700_000_002_000
  await workspace.push([artifactEvent("artifact.item.updated", demo)])
  await expect(frame.getByRole("heading", { name: "Hero v2" })).toBeVisible()

  const olderButton = commentList.getByRole("button", { name: "From v1 (older)", exact: true })
  await expect(olderButton).toBeVisible()
  await olderButton.click()
  await expect(frame.getByRole("heading", { name: "Hero v1" })).toBeVisible()

  await commentList.getByRole("button", { name: "Resolve", exact: true }).click()
  await expect(commentList).toHaveCount(0)
})
