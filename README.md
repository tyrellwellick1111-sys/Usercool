# PROJECT JARVIS

PROJECT JARVIS is a personal AI executive assistant and autonomous multi-agent orchestrator designed for daily productivity, personal knowledge management, and voice interaction. It operates on free-tier Google Gemini models, a local persistent JSON vault, a personal library with hybrid keyword/embedding search, an interactive voice interface, study packs, Pomodoro focus sprints, and proactive assistance.

---

## Key Capabilities

- **Autonomous Agent Orchestration**: Intelligently routes queries to specialist subagents (Research, Coding, Systems Architect, Planner, Writer, and Memory Curator) with real execution traces ("Why did you do that?").
- **Personal Knowledge Base (Library)**: Upload PDFs (up to 150 MB), notes, and code documents. Text is indexed into searchable chunks using free keyword and semantic search. Jarvis retrieves only the top 3 relevant chunks per turn without sending the entire library.
- **Large Attachment Handling**: High-efficiency chunked streaming upload (4 MB chunks) for documents up to 150 MB and images up to 50 MB directly into the Gemini Files API, with zero heavy file content kept in React state.
- **Bi-directional Voice Engine**: Supports speech input (Hindi, English, or bilingual) with Web Speech API and neural Gemini transcription fallback, plus multi-engine text-to-speech with friendly and Tyler personas.
- **Focus & Study Modes**: Built-in Pomodoro timer (25/5 adjustable) with spoken transition alerts, plus an automated Study Pack generator that creates summaries, flashcards, and 10 quiz questions from topics or documents.
- **Quick Capture & Routines**: One-tap intent detection for quick notes, tasks, or reminders, paired with programmable automation routines and daily briefings.
- **Private Mode & Sensitive Data Guard**: Prevents logging or saving of queries, notes, and attachments when enabled, with automatic warnings before submitting credit card numbers, passwords, OTPs, or national IDs.

---

## Setup & Running

### Prerequisites
- Node.js v22.18.0 or higher (tested on v22.24.0; required for running `node server.ts` directly in `npm start`)
- npm v10 or higher

### Installation
```bash
npm install
```

### Development Mode
```bash
npm run dev
```
Starts the full-stack Express server with Vite middleware at `http://localhost:3000`.

### Production Mode
```bash
npm run build
npm start
```
Compiles frontend assets into `dist/` and runs the production Express HTTP server on port 3000 (or the port specified by `$PORT`).

### Verification & Testing
```bash
npm run lint   # Runs TypeScript type checking across the entire project
npm test       # Runs the automated test suite across all client and server modules
```

---

## Required Secrets & Configuration

Environment variables can be defined in a `.env` file in the project root or via your hosting Secrets panel:

| Variable | Required | Description |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | **Yes** | Your Google Gemini API key. Used on the backend for multi-agent reasoning, Files API uploads, neural TTS, and transcription. Never exposed to the browser. |
| `ADMIN_PASSCODE` | **Recommended / Conditional** | Server-side admin passcode (8–128 characters) to unlock workspace APIs. Required for pre-configured/headless deployments; if omitted, Jarvis requires claiming a first-run passcode in the browser UI. |
| `PORT` | No | Server port (default: `3000`). |
| `NODE_ENV` | No | Set to `production` for serving compiled static assets from `dist/`. |

---

## Authentication & Security

- **Passcode Protection**: When `ADMIN_PASSCODE` is not set via environment variable, Jarvis initializes a claimed passcode on first startup. Passcodes are hashed with `scrypt` using unique cryptographically random salts and stored in `data/jarvis-store.json`.
- **Session Tokens**: Authenticated clients receive cryptographically signed HMAC-SHA256 session tokens passed via `Authorization: Bearer <token>`.
- **Payload & Rate Limiting**: All API routes enforce size limits (128 KB for JSON requests, 16 MB for chat media, 5 MB for binary upload chunks) and in-memory rate limiting.
- **Secret Scrubbing**: API keys, passcodes, and auth hashes are never sent in API responses, exports, or error logs.

---

## Backup & Restore

### Method 1: In-App One-Click Backup
1. In the top bar or navigation rail, open **Settings** or **Health**.
2. Click **Download Backup** (`GET /api/backup/export`).
3. A sanitized JSON snapshot (with API keys, passcodes, and auth hashes stripped) containing memories, tasks, notes, routines, and user preferences is downloaded to your device.
4. To restore, click **Restore Backup** and select your backup file.

### Method 2: Filesystem Vault Backup
All persistent state (sessions, memories, tasks, notes, agent runs, routines, and credentials) is saved to:
```
data/jarvis-store.json
```
- **Backup**: Copy `data/jarvis-store.json` to a secure backup location.
- **Restore**: Place `jarvis-store.json` into the `data/` directory and restart the server.

---

## Known Limitations

1. **Reminders & Nudges**: Proactive notifications and timer chimes trigger while the app is open in a browser tab or installed PWA window. Offline background push notifications require an external push relay.
2. **Gemini Free-Tier Quotas**: Heavy concurrent usage is subject to standard Gemini API rate limits (15 RPM / daily caps). A free-quota guard automatically downgrades to lighter models when approaching limits.
3. **Files API Retention**: Attachments uploaded to Gemini Files API expire after 48 hours according to Google's retention policy.
