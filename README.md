# VoxOps AI — Hands-Free Voice Operations, Rovo Agent & MCP Server for Jira

**VoxOps AI** is an enterprise Atlassian Forge application built for hands-busy frontline teams — **Factory Floor technicians**, **Hospital Ward clinicians**, and **Commercial Kitchen operators** — who need to triage incidents, log work, attach field photos, and navigate Jira completely hands-free without typing complex forms or learning JQL.

It combines **12-field enterprise Jira voice automation**, **7 voice-switched dynamic UI views**, **on-device WebAssembly AI speech (Phonon 31M)**, a **2-Voice mic-free Simulator for instant testing**, and native **Atlassian Rovo Agent + Rovo MCP Server** integration — all on a **zero-paid-LLM** Forge architecture.

---

## Key Capabilities

### 1. 12-Field Enterprise Jira Voice Intelligence
Speak naturally in one sentence and VoxOps AI extracts and executes structured updates across all 12 Jira Cloud fields via `api.asUser().requestJira(...)`:
- **Issue Type** (dynamic project `createmeta` fuzzy matching: Incident, Bug, Task, Service Request)
- **Summary** & **Structured ADF Description** (overview + field bullet points)
- **Workflow Status** (dynamic Transitions API with natural synonyms)
- **Priority** & **Safety Auto-Triage** (leaks, fire, smoke, overheating, oxygen/ICU hazards auto-escalate to `Highest`, `safety-critical` labels, and today's due date)
- **Assignee** (`"assign to me"` or named teammate lookup) & **Reporter** (native `asUser()` attribution)
- **Comments** (clean ADF field notes), **Labels** (lowercase hyphen-sanitized & merged), **Due Date** (relative date parsing to `YYYY-MM-DD`)
- **Worklog Time Tracking** (`POST /rest/api/3/issue/{key}/worklog` + forgotten-worklog 1-tap nudges)
- **Linked Issues** (`POST /rest/api/3/issueLink` with accurate outward/inward directionality)

### 2. One-Sentence Compound Multi-Action Execution
Eliminate 8–10 manual Jira clicks in a single spoken command:
> *"I spent 45 minutes replacing the pump on CLSD-28, add a comment that pressure is normal, tag it maintenance, mark it Done, and link it as blocking CLSD-27."*

VoxOps executes every step sequentially (`LOG_WORK` -> `COMMENT` -> `ADD_LABELS` -> `TRANSITION` -> `LINK_ISSUE`), tracks **Clicks Saved**, refreshes the queue, and speaks one crisp confirmation.

### 3. Seven Voice-Driven Dynamic UI Views
Switch operational views by voice or via the 7-mode View Bar:
1. **List View** — Live 12-field Jira Work Queue with `ACTIVE JQL` bar and quick actions.
2. **GitHub Grid View** — 12-week (84-day) interactive Jira Activity Heatmap, Open/In Progress/Closed/High summary bar, and Priority Bento Grid.
3. **Voice Kanban Board** — 3-column `To Do | In Progress | Done` board with pulsing **`MOVED BY VOICE`** card highlights.
4. **Focus War Room + Live Auto-Timer** — Arm's-length single-ticket war room with an auto-starting `HH:MM:SS` stopwatch; saying *"I'm done"* automatically logs elapsed minutes and transitions the ticket to `Done`.
5. **Visual Blocker Map** — Pure responsive SVG dependency & bottleneck graph (crimson `blocks` and amber `relates` curved arrows) with clickable Top Bottlenecks.
6. **Shift Analytics & Workload Pulse** — Pure SVG executive KPI strip (Open Tickets, Completion Rate %, Logged Time, Critical/Overdue), Priority Breakdown chart, and Assignee Workload Pulse chart.
7. **Code Red Safety Mode** — High-contrast dark-crimson emergency triage theme filtering exclusively for `Highest`/`Critical` and `safety-critical` open incidents.

### 4. Voice-Triggered Field Photo & Mobile Camera Upload
Say *"Upload a photo to CLSD-28"* to morph the Voice Assistant panel into a mobile-ready **Image Upload & Camera Panel** (Drag & Drop, File Picker, and rear camera `capture="environment"`). Photos are compressed client-side in-browser (`<canvas>`, max 1280px JPEG) and uploaded directly to Jira via RFC-compliant `multipart/form-data` using the existing `write:jira-work` scope.

### 5. 3-Tier Smart Auto-Voice Priority Manager + 2-Voice Simulator
- **Consistent Role Personas Across Every Engine**:
  - **`🤖 VoxOps AI` (Assistant — Female)**: Priority 1 On-Device **Phonon 31M WASM (`Zoey`)** -> Priority 2 Instant **Browser Neural Female** (`Microsoft Aria` / `Jenny` / `Google US English`) -> Priority 3 **Gemini Studio Voice (`Kore`)**.
  - **`👷 You (Simulated)` (Technician — Male)**: Priority 1 On-Device **Phonon 31M WASM (`Easton`)** -> Priority 2 Instant **Browser Neural Male** (`Microsoft Guy` / `Christopher` / `Ryan` / `Daniel`) -> Priority 3 **Gemini Studio Voice (`Puck`)**.
- **2-Voice "Speak & Run" & 11-Step Guided Voice Tour**: Test and record the entire 11-step workflow without needing a microphone — the Technician speaks the command aloud while Gemini + Jira execute in parallel, then VoxOps AI replies immediately.

### 6. Native Rovo Agent & Rovo MCP Server
Exposes the exact same Jira capabilities to Atlassian Rovo Chat (`rovo:agent`: **VoxOps Field Assistant**) and MCP clients (`rovo:mcp`: **VoxOps AI MCP Server**) via three shared Forge actions:
- `list-open-tickets` (open tickets, Voice-to-JQL, and Shift Briefing stats)
- `create-voice-ticket` (12-field creation + Safety Auto-Triage)
- `add-voice-comment` (single or compound worklog, comment, status transition, assignee, labels, priority, due date, and issue linking)

---

## Architecture

```mermaid
flowchart LR
  User["Frontline Operator<br/>Mic / Speak &amp; Run / Mobile Camera"] --> UI["Forge Custom UI<br/>React + TypeScript + Tailwind<br/>Strict CSP (Zero Inline Styles)"]
  UI -->|"On-Device WASM TTS<br/>(Zoey &amp; Easton)"| Phonon["Phonon 31M WASM<br/>Browser Cache API"]
  UI -->|"@forge/bridge invoke()"| Backend["Forge Backend Runtime<br/>Node.js 26 (src/index.js)"]
  Rovo["Atlassian Rovo Agent<br/>&amp; Rovo MCP Server"] --> Backend
  Backend -->|"api.asUser().requestJira()"| Jira["Jira Cloud REST API v3<br/>Issues, JQL, Transitions,<br/>Worklogs, Links, Attachments"]
  Backend -->|"HTTPS JSON + Optional TTS"| Gemini["Google Gemini API<br/>(Encrypted GEMINI_API_KEY)"]
```

---

## Project Structure

```text
voxops-ai/
├── manifest.yml                          # Forge modules (jira:globalPage, rovo:agent, rovo:mcp, actions) & least-privilege scopes
├── package.json                          # Root Forge backend dependencies (@forge/api, @forge/resolver)
├── src/
│   └── index.js                          # Custom UI resolvers, 12-field Jira API layer, Gemini parser, Rovo & MCP handlers
├── static/voxops-ui/                     # Custom UI frontend (React 19 + Vite + TypeScript + Tailwind CSS)
│   ├── index.html
│   ├── vite.config.ts                    # Relative base './' + ES module worker bundling for Forge Custom UI
│   └── src/
│       ├── App.tsx                       # Main cockpit, 3-Tier Smart Auto-Voice Router, 2-Voice Simulator & 11-Step Tour
│       ├── index.css                     # Atlassian ADS Light/Dark theme tokens, Heatmap, Bento, SVG & Code Red CSS
│       ├── types.ts                      # Shared TypeScript interfaces
│       ├── lib/
│       │   ├── speech.ts                 # Web Audio API playback, PCM streaming, SpeechRecognition & Browser Neural TTS
│       │   ├── phononEngine.ts           # Dual-mode Phonon 31M background preloader & 2-voice streaming controller
│       │   └── phononDirect.ts           # Forge-safe direct WASM runner (phonon-tts/raw) with Zoey & Easton caching
│       └── components/
│           ├── VoiceOrb.tsx              # Continuous Tap-to-Talk Orb + active speaker indicators
│           ├── TicketCardFeed.tsx        # 7-mode View Bar, Voice-to-JQL bar & 12-field Jira cards
│           ├── GitHubGridView.tsx        # 12-week 84-day Activity Heatmap + Executive Filter Bar + Bento Grid
│           ├── KanbanBoardView.tsx       # 3-column Voice Kanban Board with MOVED BY VOICE highlight
│           ├── FocusModeView.tsx         # Arm's-length Focus War Room + live auto-logging HH:MM:SS stopwatch
│           ├── BlockerMapView.tsx        # Pure SVG Dependency & Bottleneck Graph
│           ├── ShiftAnalyticsView.tsx    # Pure SVG Shift KPIs, Priority Breakdown & Assignee Workload Pulse
│           ├── CodeRedView.tsx           # High-contrast Emergency Triage mode
│           ├── ImageUploadPanel.tsx      # Drag/Drop + Mobile Camera capture with <canvas> compression
│           └── JiraDropdown.tsx          # Custom searchable Atlassian-styled popover selector
├── PRIVACY.md                            # Privacy Policy for Atlassian Forge / Marketplace
└── README.md
```

---

## Prerequisites

- **Node.js 22+** (runtime targets `nodejs26.x` on Forge Cloud)
- **Atlassian Forge CLI** (`npm install -g @forge/cli` and `forge login`)
- A **Jira Cloud** developer site
- A **Google AI Studio Gemini API Key** (free tier supported)

---

## Setup & Deployment

### 1. Install Dependencies
```bash
# Root Forge backend dependencies
npm install

# Frontend Custom UI dependencies
cd static/voxops-ui
npm install
```

### 2. Build the Custom UI Frontend
```bash
# Inside static/voxops-ui
npm run build
```

### 3. Configure Encrypted `GEMINI_API_KEY` in Forge
Never place your API key in source files. Set it as an encrypted Forge environment variable from the project root:
```bash
cd ../..
forge variables set --encrypt -e development GEMINI_API_KEY <YOUR_GEMINI_API_KEY>
```

### 4. Validate, Deploy & Install
```bash
# Validate manifest and Forge app structure
forge lint

# Deploy to development environment (approve egress on initial major version if prompted)
forge deploy --non-interactive -e development

# Install into your Jira Cloud site (use --upgrade when permissions change)
forge install --non-interactive --site <your-site>.atlassian.net --product jira --environment development
```

---

## Testing the 11-Step Guided Voice Tour (Zero Mic Required)

1. Open **Apps -> VoxOps AI** inside Jira Cloud.
2. Confirm **`Voice Sim: ON`** is enabled in the Voice Assistant header.
3. Click through steps **`1. Briefing`** -> **`11. Code Red`** in the **Guided Voice Tour** bar (or tap the **Voice Orb** to speak live with your microphone!).

---

## Security & Privacy

- **Strict Forge Custom UI CSP**: Zero inline `style={{...}}` attributes and zero inline scripts.
- **Least-Privilege Permissions**: Uses only `read:jira-work`, `write:jira-work`, and `read:jira-user` — all Jira actions run via `api.asUser()`.
- **Stateless Design**: Zero external databases; tickets, worklogs, and field photos stay strictly inside your Jira Cloud site.
- Read the full [Privacy Policy](./PRIVACY.md).
