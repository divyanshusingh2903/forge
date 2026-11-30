<!--
  Built-in skill. Name and description are registered in code at
  packages/core/src/plugin/forge-artifacts.ts. The body below becomes the
  skill's content.
-->

# HTML Artifacts in Forge

Use the artifact tools (`artifact_create`, `artifact_read`, `artifact_update`, `artifact_delete`) to publish interactive or visual HTML pages that open directly in Forge's Artifacts panel.

## When to Publish an Artifact

- **Publish an artifact** when a dedicated page reads better than chat prose: explainers, architecture or flow diagrams, ledgers and trackers, dashboards, interactive demos, calculators, and visual reports.
- **Do not publish an artifact** for short answers, simple markdown tables that fit in chat, or source code that belongs in the repository.

## Authoring Rules

1. **One self-contained `index.html`** — inline your `<style>` and `<script>` inside `index.html` unless separate asset files are genuinely needed.
2. **Theme tokens with light and dark support** — define colors as CSS custom properties in `:root`, declare `color-scheme: light dark`, override tokens in `@media (prefers-color-scheme: dark)`, and set an explicit `background` and `color` on `body`.
3. **Readable at narrow widths, no horizontal page scroll** — artifacts render inside a side panel (~360–560px) and mobile views (~390px) as well as wide screens. Use `box-sizing: border-box`, fluid grid/flex layouts that stack cleanly on narrow screens, and wrap wide tables or code blocks in their own `overflow-x: auto` container so the page never scrolls horizontally.
4. **Pinned external scripts only** — keep code inline whenever practical. Only load external scripts from pinned exact versions on `cdnjs.cloudflare.com`, `cdn.jsdelivr.net`, or `unpkg.com` (for example `https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js`). Never use `@latest` or unversioned URLs.
5. **No `localStorage`, `sessionStorage`, `indexedDB`, or cookies** — Forge renders artifacts in a sandboxed opaque origin (`CSP: sandbox allow-scripts`), where browser storage APIs throw or do not persist. For persistent ledgers, trackers, checklists, and sign-up sheets, use the injected **`window.forge.data`** API (`list(collection)`, `get(collection, docID)`, `set(collection, docID, value)`, `update(collection, docID, patch)`, `delete(collection, docID)`, `subscribe(collection, fn)`), which persists per artifact across reloads, restarts, and republishes and syncs live with the agent's `artifact_data` tool. Fall back to in-memory state if `window.forge?.data` is unavailable (e.g., when opened outside Forge).
6. **Short `<title>`** — give `<title>` a concise name matching the artifact's `title`.
7. **Size limit** — total encoded size across all files must stay within **5 MB** (enforced by the service). Trim large embedded assets or load libraries from a pinned CDN.

## Update Rules

- **Keep the ID and history**: when revising an artifact, always call `artifact_update` with its ID instead of `artifact_create`. Every update records a new numbered version users can inspect and restore.
- **Read before editing**: call `artifact_read` before editing an artifact that this session did not create or whose current files are not in context.

## Starter Skeletons

Pick the closest starter below and adapt its content, data, and controls to the user's request.

### 1. Explainer

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>How Request Routing Works</title>
    <style>
      :root {
        color-scheme: light dark;
        --bg: #f7f7f5;
        --surface: #ffffff;
        --surface-alt: #f0f0ec;
        --text: #18181b;
        --muted: #52525b;
        --border: #e4e4e7;
        --accent: #2563eb;
        --accent-soft: #eff6ff;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --bg: #111113;
          --surface: #18181b;
          --surface-alt: #222226;
          --text: #f4f4f5;
          --muted: #a1a1aa;
          --border: #2e2e34;
          --accent: #60a5fa;
          --accent-soft: #172554;
        }
      }
      *, *::before, *::after { box-sizing: border-box; }
      body {
        margin: 0;
        background: var(--bg);
        color: var(--text);
        font: 15px/1.6 system-ui, -apple-system, sans-serif;
        overflow-x: hidden;
      }
      main { max-width: 760px; margin: 0 auto; padding: 24px 16px 40px; }
      h1 { margin: 0 0 8px; font-size: clamp(1.35rem, 3vw, 1.85rem); line-height: 1.25; }
      h2 { margin: 28px 0 10px; font-size: 1.05rem; }
      p { margin: 0 0 12px; color: var(--muted); }
      .eyebrow { font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--accent); margin-bottom: 6px; }
      .flow { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin: 18px 0; }
      .card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 14px; }
      .card h3 { margin: 0 0 4px; font-size: 0.95rem; color: var(--text); }
      .card p { margin: 0; font-size: 0.88rem; }
      .callout { background: var(--accent-soft); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; color: var(--text); margin-top: 18px; }
      .callout p { color: var(--text); margin: 0; font-size: 0.92rem; }
    </style>
  </head>
  <body>
    <main>
      <div class="eyebrow">Explainer</div>
      <h1>How Request Routing Works</h1>
      <p>Replace this lead paragraph with a concise, concrete overview of the topic.</p>

      <h2>Pipeline Stages</h2>
      <section class="flow" aria-label="Stages">
        <article class="card">
          <h3>1. Ingress</h3>
          <p>Terminates TLS and matches the request path.</p>
        </article>
        <article class="card">
          <h3>2. Validation</h3>
          <p>Checks schema constraints and authentication.</p>
        </article>
        <article class="card">
          <h3>3. Handler</h3>
          <p>Runs domain logic and returns a typed response.</p>
        </article>
      </section>

      <aside class="callout">
        <p><strong>Key takeaway:</strong> Keep visual diagrams focused on one mental model per section.</p>
      </aside>
    </main>
  </body>
</html>
```

### 2. Ledger / Tracker

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Expense Ledger</title>
    <style>
      :root {
        color-scheme: light dark;
        --bg: #f7f7f5;
        --surface: #ffffff;
        --text: #18181b;
        --muted: #52525b;
        --border: #e4e4e7;
        --accent: #0f766e;
        --accent-fg: #ffffff;
        --pill: #f0fdfa;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --bg: #111113;
          --surface: #18181b;
          --text: #f4f4f5;
          --muted: #a1a1aa;
          --border: #2e2e34;
          --accent: #2dd4bf;
          --accent-fg: #042f2e;
          --pill: #134e4a;
        }
      }
      *, *::before, *::after { box-sizing: border-box; }
      body {
        margin: 0;
        background: var(--bg);
        color: var(--text);
        font: 14px/1.5 system-ui, -apple-system, sans-serif;
        overflow-x: hidden;
      }
      main { max-width: 820px; margin: 0 auto; padding: 20px 16px 36px; }
      h1 { margin: 0 0 14px; font-size: clamp(1.25rem, 3vw, 1.6rem); }
      .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; margin-bottom: 16px; }
      .stat, .panel { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 12px; }
      .stat-label { font-size: 12px; color: var(--muted); }
      .stat-value { font-size: 1.25rem; font-weight: 600; font-variant-numeric: tabular-nums; }
      form { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
      input, select, button {
        font: inherit;
        border-radius: 8px;
        border: 1px solid var(--border);
        padding: 7px 10px;
        background: var(--surface);
        color: var(--text);
      }
      input[type="text"] { flex: 1 1 160px; min-width: 0; }
      input[type="number"] { width: 100px; }
      button.primary { background: var(--accent); color: var(--accent-fg); border-color: transparent; font-weight: 600; cursor: pointer; }
      button.status { font-size: 12px; padding: 3px 8px; background: var(--pill); cursor: pointer; }
      .table-wrap { overflow-x: auto; }
      table { width: 100%; border-collapse: collapse; min-width: 300px; }
      th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--border); }
      th { font-size: 12px; color: var(--muted); font-weight: 600; }
      td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
    </style>
  </head>
  <body>
    <main>
      <h1>Expense Ledger</h1>
      <section class="stats" id="stats" aria-label="Summary"></section>
      <div class="panel">
        <form id="add-form">
          <input id="label" type="text" placeholder="Item description" required />
          <input id="amount" type="number" step="0.01" min="0" placeholder="0.00" required />
          <button class="primary" type="submit">Add entry</button>
        </form>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Item</th><th>Status</th><th class="num">Amount</th></tr>
            </thead>
            <tbody id="rows"></tbody>
          </table>
        </div>
      </div>
    </main>
    <script>
      // Uses Forge's persistent per-artifact store when inside Forge, with an in-memory fallback outside.
      const store = window.forge && window.forge.data
      let entries = [
        { id: "seed_1", label: "Domain renewal", amount: 18, settled: true },
        { id: "seed_2", label: "Hosting invoice", amount: 42, settled: false },
      ]
      const statsEl = document.getElementById("stats")
      const rowsEl = document.getElementById("rows")
      const fmt = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" })

      function toEntry(doc) {
        return { id: doc.id, label: String(doc.value.label || ""), amount: Number(doc.value.amount || 0), settled: Boolean(doc.value.settled) }
      }

      async function reload() {
        if (!store) return render()
        try {
          const docs = await store.list("entries")
          entries = docs.map(toEntry)
        } catch {}
        render()
      }

      function render() {
        const total = entries.reduce((sum, item) => sum + item.amount, 0)
        const open = entries.filter((item) => !item.settled).reduce((sum, item) => sum + item.amount, 0)
        statsEl.innerHTML = [
          ["Entries", String(entries.length)],
          ["Total", fmt.format(total)],
          ["Outstanding", fmt.format(open)],
        ].map(([label, value]) => `<div class="stat"><div class="stat-label">${label}</div><div class="stat-value">${value}</div></div>`).join("")

        rowsEl.innerHTML = ""
        for (const item of entries) {
          const tr = document.createElement("tr")
          const name = document.createElement("td")
          name.textContent = item.label
          const status = document.createElement("td")
          const toggle = document.createElement("button")
          toggle.type = "button"
          toggle.className = "status"
          toggle.textContent = item.settled ? "Settled" : "Open"
          toggle.addEventListener("click", async () => {
            item.settled = !item.settled
            render()
            if (store) await store.update("entries", item.id, { settled: item.settled }).catch(() => {})
          })
          status.appendChild(toggle)
          const amount = document.createElement("td")
          amount.className = "num"
          amount.textContent = fmt.format(item.amount)
          tr.append(name, status, amount)
          rowsEl.appendChild(tr)
        }
      }

      document.getElementById("add-form").addEventListener("submit", async (event) => {
        event.preventDefault()
        const label = document.getElementById("label")
        const amount = document.getElementById("amount")
        const value = Number(amount.value)
        if (!label.value.trim() || !Number.isFinite(value)) return
        const row = { label: label.value.trim(), amount: value, settled: false }
        label.value = ""
        amount.value = ""
        if (store) {
          try {
            const saved = await store.set("entries", row)
            entries = [...entries.filter((item) => item.id !== saved.id), toEntry(saved)]
            render()
            return
          } catch {}
        }
        entries.unshift({ id: `row_${Date.now()}`, ...row })
        render()
      })

      if (store) {
        store.subscribe("entries", () => { void reload() })
      }
      void reload()
    </script>
  </body>
</html>
```

### 3. Interactive Demo

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Spring Curve Demo</title>
    <style>
      :root {
        color-scheme: light dark;
        --bg: #f7f7f5;
        --surface: #ffffff;
        --text: #18181b;
        --muted: #52525b;
        --border: #e4e4e7;
        --accent: #7c3aed;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --bg: #111113;
          --surface: #18181b;
          --text: #f4f4f5;
          --muted: #a1a1aa;
          --border: #2e2e34;
          --accent: #a78bfa;
        }
      }
      *, *::before, *::after { box-sizing: border-box; }
      body {
        margin: 0;
        background: var(--bg);
        color: var(--text);
        font: 14px/1.5 system-ui, -apple-system, sans-serif;
        overflow-x: hidden;
      }
      main { max-width: 820px; margin: 0 auto; padding: 20px 16px 36px; }
      h1 { margin: 0 0 14px; font-size: clamp(1.25rem, 3vw, 1.6rem); }
      .layout { display: grid; grid-template-columns: minmax(0, 240px) minmax(0, 1fr); gap: 14px; }
      @media (max-width: 640px) { .layout { grid-template-columns: 1fr; } }
      .card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 14px; min-width: 0; }
      label { display: flex; flex-direction: column; gap: 4px; margin-bottom: 12px; font-size: 13px; color: var(--muted); }
      .row { display: flex; justify-content: space-between; color: var(--text); font-weight: 500; font-variant-numeric: tabular-nums; }
      input[type="range"] { width: 100%; accent-color: var(--accent); }
      button { font: inherit; padding: 6px 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); color: var(--text); cursor: pointer; }
      svg { display: block; width: 100%; height: auto; }
    </style>
  </head>
  <body>
    <main>
      <h1>Spring Curve Demo</h1>
      <div class="layout">
        <section class="card" aria-label="Controls">
          <label>
            <span class="row"><span>Stiffness</span><output id="k-out">180</output></span>
            <input id="k" type="range" min="40" max="400" value="180" />
          </label>
          <label>
            <span class="row"><span>Damping</span><output id="d-out">18</output></span>
            <input id="d" type="range" min="4" max="40" value="18" />
          </label>
          <button id="reset" type="button">Reset</button>
        </section>
        <section class="card" aria-label="Preview">
          <svg viewBox="0 0 360 180" role="img" aria-label="Spring response curve">
            <line x1="16" y1="90" x2="344" y2="90" stroke="var(--border)" stroke-dasharray="4 4" />
            <path id="curve" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" />
          </svg>
        </section>
      </div>
    </main>
    <script>
      const kInput = document.getElementById("k")
      const dInput = document.getElementById("d")
      const kOut = document.getElementById("k-out")
      const dOut = document.getElementById("d-out")
      const curve = document.getElementById("curve")

      function draw() {
        const k = Number(kInput.value)
        const d = Number(dInput.value)
        kOut.textContent = String(k)
        dOut.textContent = String(d)
        let x = 0
        let v = 0
        const dt = 0.016
        const pts = []
        for (let i = 0; i <= 120; i++) {
          const px = 16 + (i / 120) * 328
          const py = 150 - x * 60
          pts.push(`${i === 0 ? "M" : "L"}${px.toFixed(1)} ${py.toFixed(1)}`)
          const a = k * (1 - x) - d * v
          v += a * dt
          x += v * dt
        }
        curve.setAttribute("d", pts.join(" "))
      }

      kInput.addEventListener("input", draw)
      dInput.addEventListener("input", draw)
      document.getElementById("reset").addEventListener("click", () => {
        kInput.value = "180"
        dInput.value = "18"
        draw()
      })
      draw()
    </script>
  </body>
</html>
```
