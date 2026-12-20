# Privacy Policy — VoxOps AI for Jira

**Effective Date:** December 20, 2026  
**Application:** VoxOps AI (Atlassian Forge App, Rovo Agent & MCP Server)

This Privacy Policy explains how **VoxOps AI** ("the App") handles information when installed and used inside Atlassian Jira Cloud.

---

## 1. Summary

VoxOps AI is a **stateless** Atlassian Forge application designed for hands-free Jira operations.  
- **No external database:** VoxOps AI does **not** operate any external database or retain copies of your Jira issues, voice transcripts, or uploaded photos.
- **Atlassian-native authorization:** All Jira reads and writes execute strictly on behalf of the signed-in user (`api.asUser()`), honoring existing Jira project permissions, roles, and audit trails.
- **Zero-tracking design:** The App does not use third-party advertising trackers, behavioral analytics, or data brokers.

---

## 2. Information Accessed & Jira Permissions

VoxOps AI requests only the minimum Atlassian Forge scopes required to operate:

| Scope | Purpose |
|---|---|
| `read:jira-work` | Read accessible projects, open/completed issues, transitions, issue link types, attachments metadata, and JQL search results. |
| `write:jira-work` | Create issues, post comments, transition workflow status, update priority/labels/due date/assignee, log worklogs, link issues, and attach photos. |
| `read:jira-user` | Identify the signed-in Jira user (`myself`) and search assignable teammates when a user assigns a ticket by voice. |

All ticket changes are persisted directly inside your Atlassian Jira Cloud site under your existing Atlassian Data Processing Addendum and residency controls.

---

## 3. How Voice, AI, and Photos Are Processed

### A. Microphone & Voice Recognition
- Voice capture is triggered only when the user taps **Tap to Talk** or enables **Live Talk**.
- Speech-to-text transcription is handled client-side by your browser's native Web Speech API (`SpeechRecognition`). VoxOps AI never records, stores, or uploads raw microphone audio files.

### B. AI Intent Parsing & Optional Studio Speech (Google Gemini API)
- When a user issues a voice or text command, the command text and a compact snapshot of currently visible Jira tickets (key, summary, status, priority, assignee, labels, due date) are transmitted over HTTPS from Forge's backend to the **Google Gemini API** (`https://generativelanguage.googleapis.com`) to parse structured Jira actions and generate concise spoken confirmations.
- When optional **Gemini Studio Voice** playback is active, only the short spoken confirmation text is sent to synthesize audio in memory; synthesized audio is cached temporarily in browser memory for replay and discarded on page reload.
- No credentials or Jira authentication tokens are ever sent to Google.

### C. On-Device Local AI Speech (Phonon 31M WebAssembly)
- When **Local AI** speech runs, speech synthesis executes **100% locally inside your browser** via WebAssembly.
- Public open-source model weights and voice embeddings are downloaded read-only from Hugging Face (`https://huggingface.co`, `https://*.hf.co`, `https://*.huggingface.co`) and stored in your browser's local Cache API (`phonon-tts-v1`).
- **No Jira data, user identity, or spoken text is ever transmitted to Hugging Face.**

### D. Field Photos & Mobile Camera Attachments
- When you upload a photo or capture an image from a mobile camera, the image is resized and compressed locally in your browser via HTML5 `<canvas>` and uploaded directly through the Forge backend to your Jira Cloud issue via Jira's native Attachments API (`POST /rest/api/3/issue/{issueKey}/attachments`).
- Photos are stored exclusively in your Jira Cloud instance and are never sent to external AI services or third-party storage.

---

## 4. Local Browser Storage

VoxOps AI stores only non-sensitive operational data in your browser:
- **`localStorage` (`voxops-ui-theme`)**: Remembers your Light or Dark mode preference.
- **Browser Cache API (`phonon-tts-v1`)**: Caches public Phonon 31M model weights and voice embeddings locally so they do not re-download on each visit.

---

## 5. External Egress & Third-Party Services

In accordance with `manifest.yml`, VoxOps AI communicates only with:
1. **Atlassian Cloud APIs** (via `@forge/api` `api.asUser().requestJira`) — Jira workspace operations.
2. **Google Gemini API** (`https://generativelanguage.googleapis.com`, backend egress) — natural-language intent parsing and optional Studio Voice synthesis.
3. **Hugging Face CDN** (`https://huggingface.co`, `https://*.hf.co`, `https://*.huggingface.co`, client read-only egress) — downloading public Phonon 31M WebAssembly model weights and voice presets.

---

## 6. Security Practices

- Hosted on Atlassian's managed **Forge Cloud** runtime (`nodejs26.x`).
- Enforces strict Forge Custom UI Content Security Policy (zero inline scripts and zero inline styles).
- API keys (`GEMINI_API_KEY`) are stored exclusively as encrypted Forge environment variables and are never bundled into frontend code or source repositories.
- All external network requests use HTTPS/TLS encryption in transit.

---

## 7. Data Retention & Deletion

- **Jira Data:** Managed and deleted directly within your Atlassian Jira Cloud site according to your organization's retention policies.
- **App Access:** Jira administrators can revoke all access immediately at any time by uninstalling **VoxOps AI** from **Jira Settings -> Apps -> Manage apps**.
- **Local Browser Cache:** Users can clear the cached theme preference and Phonon model weights at any time via their browser's "Clear site data" settings.

---

## 8. Changes & Contact

We may update this Privacy Policy as VoxOps AI evolves; any updates will be reflected by the Effective Date at the top of this document.

For privacy questions, security reports, or data inquiries, please open an issue or contact the maintainer via this project's GitHub repository.
