# VoxOps AI — Hands-Free Voice Operations for Jira Cloud

`Atlassian Forge (Rovo Agent | Rovo MCP Server)` · `Jira Custom UI` · `Phonon 31M WASM` · `Google Gemini AI`

**VoxOps AI** is a stateless Atlassian Forge Custom UI application (`jira:globalPage`, `nodejs26.x`) built for hands-busy field teams in factories, hospitals, commercial kitchens, and warehouses. Operators speak naturally to triage, create, update, log time, link blockers, and attach field photos across 12 Jira fields without stopping to fill out forms or write JQL. The app also exposes the same Jira workflows natively through an Atlassian **Rovo Agent** and **Rovo MCP Server**.

- **Demo Video (YouTube):** https://www.youtube.com/watch?v=ub6pSBLXvLM
- **Judge Installation Link:** Provided via our official Codegeist 2026 Devpost submission.
- **Privacy Policy:** [./PRIVACY.md](./PRIVACY.md)

---

## Key Features & 7 Voice-Driven Operational Views

### 3-Tier Smart Voice Engine
- **Priority 1 — On-Device Phonon 31M WebAssembly TTS:** Runs locally in the browser via WebAssembly (Zoey Female for the assistant, Easton Male for simulated technician voice) with zero server audio cost. Public weights cache locally in Browser Cache API (`phonon-tts-v1`).
- **Priority 2 — Browser Neural TTS Fallback:** Instant zero-latency playback via `window.speechSynthesis` while Phonon warms up or if WebAssembly is unavailable.
- **Priority 3 — Optional Gemini Studio TTS:** Server-synthesized audio via `synthesizeSpeech` with in-memory replay caching.
- **Speech-to-Text (STT):** Client-side capture via browser-native Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) with continuous hands-free **Live Talk** mode.

### 7 Operational Views
Switch views by voice or via the view bar inside the Jira Work Queue:
1. **List View:** 12-field Jira work queue with filter tabs (`All`, `High Priority`, `Overdue`, `In Progress`) and an `Active JQL` bar.
2. **GitHub Grid View:** 12-week (84-day) interactive Jira activity heatmap, Open/In Progress/Closed/High filter bar, and Priority Bento Grid.
3. **Kanban Board:** 3-column `To Do | In Progress | Done` board with voice transition highlights (`NEW TICKET`, `MOVED BY VOICE`) and quick transitions.
4. **Focus War Room:** Single-ticket view with an auto-starting `HH:MM:SS` stopwatch; saying *"I'm done"* automatically logs elapsed minutes and transitions the ticket to `Done`.
5. **Blocker Map:** Pure SVG dependency and bottleneck graph mapping Jira `issuelinks` (`blocks`, `duplicates`, `relates to`).
6. **Shift Analytics:** Pure SVG KPI strip (Open Tickets, Completion Rate, Total Logged Time, Critical/Overdue), Priority Breakdown chart, and Assignee Workload Pulse chart.
7. **Code Red Mode:** High-contrast emergency triage mode filtering exclusively for `Highest`/`Critical` and `safety-critical` open incidents.

### Native Jira Actions
- **1-Sentence Multi-Action Execution:** Combine worklog logging, comments, labels, status transitions, assignee updates, priority/due date changes, and issue links in one spoken command.
- **Voice-to-JQL Filtering:** Translate natural-language queries (e.g., *"Show me all high priority open tickets"*) into scoped, read-only Jira Cloud JQL queries.
- **Safety Auto-Triage:** Escalates safety hazards (leaks, fire, smoke, overheating, oxygen/ICU alerts) to `Highest` priority, `safety-critical` labels, and today's due date.
- **Field Photo & Camera Attachments:** Compresses photos client-side via offscreen HTML5 `<canvas>` (max 1280px JPEG) and uploads directly to Jira's native Attachments API (`POST /rest/api/3/issue/{key}/attachments`).
- **Live Shift Handover Summary:** Real-time summary banner (`Open`, `High/Highest`, `In Progress`, `Overdue`, `Blocked`, and `Top Priority`) synchronized continuously with the ticket queue.

---

## Rovo Agent | Rovo MCP Server

VoxOps AI declares and implements native Atlassian Rovo AI and MCP modules in [manifest.yml](./manifest.yml) backed by full Jira Cloud REST API v3 handlers in [src/index.js](./src/index.js) (zero stubs):

- **Rovo Agent (`rovo:agent`):** `voxops-field-assistant` (**VoxOps Field Assistant**) with a domain-tuned system prompt, `app.rovo` discovery metadata (`tag: voxops`), and 3 conversation starters.
- **3 Shared Rovo Action Modules (`action`):**
  - `list-open-tickets` (`index.listOpenTickets`) — Lists 12-field open Jira tickets, executes read-only JQL filters, and returns Shift Briefing statistics.
  - `create-voice-ticket` (`index.createVoiceTicket`) — Creates Jira tickets with dynamic `createmeta` Issue Type matching, structured ADF descriptions, Safety Auto-Triage, Assignee resolution, sanitized Labels, and Due Date.
  - `add-voice-comment` (`index.addVoiceComment`) — Runs single or compound updates across ADF comments, workflow transitions, assignee, labels, priority, due date, worklogs, and issue links.
- **Rovo MCP Server (`rovo:mcp`):** `voxops-mcp` (**VoxOps AI MCP Server**) exposing the same three Jira action tools (`list-open-tickets`, `create-voice-ticket`, `add-voice-comment`) natively.

---

## Architecture & Security (Verified)

```text
Voice Input / Mic / 2-Voice Sim / Camera
  └─> Atlassian Forge Custom UI (React 19 + TypeScript + Vite, zero inline scripts/styles)
        ├─> On-Device Phonon 31M WASM TTS (read-only weights from Hugging Face -> Cache API)
        └─> @forge/bridge invoke()
              └─> Atlassian Forge Backend (nodejs26.x, src/index.js)
                    ├─> Rovo Agent (rovo:agent) & Rovo MCP Server (rovo:mcp) -> 3 shared actions
                    ├─> Google Gemini API (HTTPS, encrypted GEMINI_API_KEY + rule-based fallback)
                    └─> Native Jira Cloud REST API v3 (100% api.asUser().requestJira)
```

- **Minimal Forge Scopes:** `read:jira-work`, `write:jira-work`, `read:jira-user`.
- **User-Scoped Authorization:** 100% `api.asUser().requestJira(...)` across all Jira API calls (**0** `api.asApp()` calls), preserving native Jira permissions and audit logs.
- **Stateless & Zero External Database:** No external database, no Forge KVS, and no Forge SQL. All tickets, comments, worklogs, links, and photo attachments stay inside your Jira Cloud site.
- **Client-Side Storage & CSP:** `localStorage` stores only `voxops-ui-theme` (Light/Dark preference); Cache API (`phonon-tts-v1`) stores public Phonon model weights. Custom UI uses zero inline scripts and zero inline styles, with `permissions.content.scripts: ['unsafe-eval']` declared strictly for WebAssembly compilation of Phonon 31M.

---

## Judge Testing Guide (No Microphone Required)

1. Install **VoxOps AI** on a Jira Cloud site using the **Judge Installation Link** above.
2. Open **Apps → VoxOps AI** from the Jira sidebar.
3. Confirm **`Auto`** voice mode is selected and **`Voice Sim: ON`** is enabled in the Voice Assistant panel (no microphone required).
4. Click through the **11-Step Guided Voice Tour** (`1. Briefing` through `11. Code Red`) or type any custom natural-language command into the input bar and click **Speak & Run**.
5. Verify every created ticket, priority escalation, worklog entry, comment, photo attachment, status transition, and issue link directly inside native Jira Cloud.
6. Open **Rovo Chat** (or a connected MCP client) and test **VoxOps Field Assistant** / **VoxOps AI MCP Server** using the conversation starters or direct Jira prompts.

---

## Local Development & Deployment

### Prerequisites
- Node.js 22+ (Forge runtime targets `nodejs26.x`)
- Atlassian Forge CLI (`npm install -g @forge/cli` and `forge login`)
- A Jira Cloud developer site and a Google Gemini API key

### Build & Deploy
```bash
# 1. Install root and Custom UI dependencies
npm install
cd static/voxops-ui && npm install

# 2. Build the Custom UI static bundle
npm run build
cd ../..

# 3. Set GEMINI_API_KEY as an encrypted Forge environment variable (never commit keys)
forge variables set --encrypt -e development GEMINI_API_KEY <YOUR_GEMINI_API_KEY>

# 4. Validate, deploy, and install
forge lint
forge deploy --non-interactive -e development
forge install --non-interactive --site <your-site>.atlassian.net --product jira --environment development
```
