<div align="center">

```
 ██████╗ ██████╗ ██████╗ ██████╗  ██████╗ ██╗  ██╗██╗   ██╗
██╔═══██╗██╔══██╗██╔══██╗██╔══██╗██╔═══██╗╚██╗██╔╝╚██╗ ██╔╝
██║   ██║██████╔╝██████╔╝██████╔╝██║   ██║ ╚███╔╝  ╚████╔╝ 
██║   ██║██╔══██╗██╔═══╝ ██╔══██╗██║   ██║ ██╔██╗   ╚██╔╝  
╚██████╔╝██║  ██║██║     ██║  ██║╚██████╔╝██╔╝ ██╗   ██║   
 ╚═════╝ ╚═╝  ╚═╝╚═╝     ╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═╝   ╚═╝  
```

**`KEY ROTATION DAEMON`** — OpenRouter API key proxy for Zed Editor

![Node.js](https://img.shields.io/badge/Node.js-22+-339933?style=flat-square&logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-5.x-000000?style=flat-square&logo=express&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-00e5ff?style=flat-square)
![Port](https://img.shields.io/badge/Port-3456-a855f7?style=flat-square)
![Status](https://img.shields.io/badge/Status-Active-00ff9d?style=flat-square)

*Transparently rotate between multiple OpenRouter API keys when rate limits hit — zero downtime, zero Zed restarts.*

</div>

---

## `// WHAT IS THIS`

**ORPROXY** is a lightweight local proxy server that sits between [Zed Editor](https://zed.dev) and [OpenRouter](https://openrouter.ai). When an API key hits its request limit (`429`), runs out of credits (`402`), or becomes invalid (`401`), the proxy **silently catches the error, rotates to the next key, and retries the request** — Zed never sees the failure.

It ships with a **terminal-aesthetic live dashboard** at `/_dashboard` showing per-key usage bars, request logs, and analytics charts.

```
┌─ WITHOUT ORPROXY ──────────────────────────────────────────────┐
│  Zed  ──→  OpenRouter  ──→  429 ERROR  ──→  ✗ Request fails   │
│           (key exhausted)                    You must manually  │
│                                              swap keys in Zed   │
└────────────────────────────────────────────────────────────────┘

┌─ WITH ORPROXY ─────────────────────────────────────────────────┐
│  Zed  ──→  localhost:3456  ──→  OpenRouter                     │
│                │                    │                           │
│                │            429 received                        │
│                │                    │                           │
│                ├── rotate to Key 2 ─┘                          │
│                │                                                │
│                └──→  OpenRouter (Key 2)  ──→  ✓ Success        │
└────────────────────────────────────────────────────────────────┘
```

---

## `// FEATURES`

| Feature | Description |
|---|---|
| **Auto Key Rotation** | Switches keys on `429`, `402`, `401` — retries same request instantly |
| **Live Dashboard** | Terminal-style UI at `/_dashboard`, auto-refreshes every 3s |
| **Per-key Stats** | Usage bars, error counts, last-used timestamps per key |
| **Request Log** | Last 200 requests with model, status, latency, rotation events |
| **Hot Reload** | Add keys without restart via `kill -HUP` |
| **Zero Config** | One JSON file. No database. No auth. |
| **Streaming passthrough** | SSE streams work transparently |
| **Stats API** | Machine-readable JSON at `/_api/stats` |

---

## `// ARCHITECTURE`

```
                        ┌──────────────────────────────────────┐
                        │           ORPROXY  :3456              │
                        │                                        │
  ┌──────────┐          │  ┌────────────┐   ┌────────────────┐  │
  │          │  HTTP    │  │            │   │   Key Manager  │  │
  │   ZED    │ ──────→  │  │   Express  │──→│                │  │
  │  EDITOR  │          │  │   Router   │   │  keys.json     │  │
  │          │          │  │            │   │  ┌──────────┐  │  │
  └──────────┘          │  └─────┬──────┘   │  │ KEY_01 ▶ │  │  │
                        │        │          │  │ KEY_02   │  │  │
  ┌──────────┐          │        │ inject   │  │ KEY_03   │  │  │
  │          │  HTTP    │        │ Bearer   │  └──────────┘  │  │
  │DASHBOARD │ ──────→  │        ▼          └────────────────┘  │
  │ browser  │          │  ┌────────────┐                        │
  │          │          │  │  HTTPS req │──────────────────────→ │──→ openrouter.ai
  └──────────┘          │  │  forwarder │←────────────────────── │←── response
                        │  └────────────┘                        │
                        │                                        │
                        │  /_dashboard  /_api/stats  /_status   │
                        └──────────────────────────────────────┘
```

---

## `// PREREQUISITES`

```bash
node --version   # requires v18+  (v22 recommended)
npm --version    # any recent version
```

---

## `// INSTALLATION`

```bash
# 1. Clone the repo
git clone https://github.com/YOUR_USERNAME/orproxy.git
cd orproxy

# 2. Install dependencies
npm install

# 3. Add your OpenRouter API keys
cp keys.example.json keys.json
# then edit keys.json with your real keys (see Configuration)

# 4. Start the proxy
node proxy.js
```

---

## `// CONFIGURATION`

### `keys.json`

```json
{
  "keys": [
    "sk-or-v1-YOUR_FIRST_KEY_HERE",
    "sk-or-v1-YOUR_SECOND_KEY_HERE",
    "sk-or-v1-YOUR_THIRD_KEY_HERE"
  ]
}
```

> [!IMPORTANT]
> `keys.json` is listed in `.gitignore` — your keys will never be committed.
> Keys are tried **in order**. When one is exhausted, the proxy moves to the next and never goes back.

### `proxy.js` constants (top of file)

```js
const PORT = 3456;          // change if 3456 is in use
const MAX_LOG_ENTRIES = 200; // dashboard log history size
const ROTATE_ON_CODES = new Set([429, 402, 401]); // HTTP codes that trigger rotation
```

---

## `// ZED EDITOR SETUP`

Open `~/.config/zed/settings.json` (macOS: `~/Library/Application Support/Zed/settings.json`) and add:

```jsonc
{
  "language_models": {
    "openai_compatible": {
      "OpenRouter (Free)": {
        "api_url": "http://localhost:3456/api/v1",
        "available_models": [
          {
            "name": "qwen/qwen3-coder:free",
            "display_name": "Qwen3 Coder 480B",
            "max_tokens": 1048576,
            "max_output_tokens": 262000,
            "capabilities": {
              "tools": true,
              "images": false,
              "parallel_tool_calls": true
            },
            "prompt_cache_key": "qwen3-coder"
          },
          {
            "name": "nvidia/nemotron-3-nano-30b-a3b:free",
            "display_name": "Nemotron Nano 30B A3B",
            "max_tokens": 256000,
            "max_output_tokens": 16000,
            "capabilities": {
              "tools": false,
              "images": false,
              "parallel_tool_calls": false
            },
            "prompt_cache_key": "nemotron-nano-30b"
          }
        ]
      }
    }
  },
  "agent": {
    "default_model": {
      "provider": "openai_compatible/OpenRouter (Free)",
      "model": "qwen/qwen3-coder:free"
    }
  }
}
```

Then in **Zed's Agent Panel → Configure**, set the API key for `OpenRouter (Free)` to any non-empty dummy value (e.g. `dummy`) — the proxy injects the real key.

> [!NOTE]
> The full `settings.json` with all 7 free models pre-configured is included in this repo as `zed-settings.jsonc`.

---

## `// DASHBOARD`

Once running, open your browser to:

```
http://localhost:3456/_dashboard
```

The dashboard has three tabs:

```
┌─ OVERVIEW ────────────────────────────────────────────────────┐
│  4 metric cards: total requests / active keys / rotations / uptime
│  Per-key usage bars with % fill and glow effect
│  Mini request log (last 8 entries)
└───────────────────────────────────────────────────────────────┘

┌─ REQUEST LOG ─────────────────────────────────────────────────┐
│  Full scrollable log: time / model / key / status / latency / event
│  ⚡ KEY ROTATED events highlighted in amber
└───────────────────────────────────────────────────────────────┘

┌─ ANALYTICS ───────────────────────────────────────────────────┐
│  Bar chart: requests + errors per key
│  Donut chart: request share across keys
│  Key health table + session info
└───────────────────────────────────────────────────────────────┘
```

Sidebar shows all keys with live status (`ACTIVE` / `STANDBY` / `DEAD`) and a usage bar. Status bar at the bottom shows current proxy state at all times.

---

## `// API ENDPOINTS`

| Endpoint | Method | Description |
|---|---|---|
| `/_dashboard` | `GET` | Live HTML dashboard |
| `/_api/stats` | `GET` | JSON stats (used by dashboard) |
| `/_status` | `GET` | Legacy JSON status |
| `/api/v1/*` | `ALL` | Proxied to `openrouter.ai` |

### `/_api/stats` response shape

```json
{
  "sessionStart": 1718000000000,
  "totalRequests": 42,
  "totalRotations": 1,
  "currentIndex": 1,
  "keys": [
    {
      "masked": "sk-or-v1-abc...f3a2",
      "used": 50,
      "errors": 1,
      "exhausted": true,
      "lastUsed": "2026-06-11T10:49:33.000Z",
      "models": { "qwen/qwen3-coder:free": 50 }
    }
  ],
  "log": [
    {
      "ts": "2026-06-11T10:57:12.000Z",
      "keyMasked": "sk-or-v1-def...b912",
      "model": "qwen/qwen3-coder:free",
      "status": 200,
      "rotated": false,
      "ms": 843
    }
  ]
}
```

---

## `// RUNNING AS A DAEMON`

### macOS — LaunchAgent (auto-start on login)

Create `~/Library/LaunchAgents/com.orproxy.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>             <string>com.orproxy</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/FULL/PATH/TO/orproxy/proxy.js</string>
  </array>
  <key>WorkingDirectory</key>  <string>/FULL/PATH/TO/orproxy</string>
  <key>RunAtLoad</key>         <true/>
  <key>KeepAlive</key>         <true/>
  <key>StandardOutPath</key>   <string>/tmp/orproxy.log</string>
  <key>StandardErrorPath</key> <string>/tmp/orproxy.log</string>
</dict>
</plist>
```

```bash
launchctl load ~/Library/LaunchAgents/com.orproxy.plist
launchctl start com.orproxy
```

### Linux — systemd user service

Create `~/.config/systemd/user/orproxy.service`:

```ini
[Unit]
Description=ORPROXY — OpenRouter Key Rotation Daemon

[Service]
ExecStart=/usr/bin/node /FULL/PATH/TO/orproxy/proxy.js
WorkingDirectory=/FULL/PATH/TO/orproxy
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
```

```bash
systemctl --user enable --now orproxy
systemctl --user status orproxy
journalctl --user -u orproxy -f   # live logs
```

### Quick scripts (included)

```bash
bash start.sh    # start in background, writes PID to proxy.pid
bash stop.sh     # stop background instance
```

---

## `// HOT RELOAD`

Add or remove keys from `keys.json` at any time — no restart needed:

```bash
# Edit keys.json, then:
kill -HUP $(cat proxy.pid)

# or if running via systemd:
systemctl --user kill -s HUP orproxy
```

The proxy reloads the file and prints updated key status to the log.

---

## `// KEY ROTATION LOGIC`

```
Request arrives
      │
      ▼
Inject Bearer token from CURRENT_KEY
      │
      ▼
Forward to openrouter.ai
      │
      ├── 2xx / 3xx / 4xx (not in rotate set)
      │         │
      │         └──→  Return response to Zed  ✓
      │
      └── 429 / 402 / 401
                │
                ├── Mark current key as EXHAUSTED
                ├── Increment rotation counter
                │
                ├── Find next non-exhausted key
                │         │
                │         ├── Found  ──→  Retry with new key (recursive)
                │         │
                │         └── None left  ──→  Return original error to Zed ✗
                │
                └── Log rotation event to dashboard
```

---

## `// RECOMMENDED FREE MODELS`

All models below are available free on OpenRouter. Add `:free` suffix to the model name.

| Model | ID | Active Params | Context | Best For |
|---|---|---|---|---|
| **Qwen3 Coder 480B** | `qwen/qwen3-coder:free` | 35B / 480B | 1M | Primary coder, agentic tasks |
| **Poolside Laguna M.1** | `poolside/laguna-m.1:free` | flagship | 262K | SWE-style coding agent |
| **Poolside Laguna XS.2** | `poolside/laguna-xs.2:free` | compact | 262K | Fast completions |
| **Nemotron Nano 30B A3B** | `nvidia/nemotron-3-nano-30b-a3b:free` | **3B** / 30B | 256K | Ultra-fast, token-efficient |
| **Nemotron Super 120B** | `nvidia/nemotron-3-super-120b-a12b:free` | 12B / 120B | 1M | Deep reasoning |
| **GPT-OSS 20B** | `openai/gpt-oss-20b:free` | 3.6B / 20B | 131K | General fallback |

> [!TIP]
> Free models share capacity across all users and have a limit of ~200 req/day and ~20 req/min per key.
> ORPROXY handles the `429`s from rate limiting automatically.
> Always include `:free` in the model name — omitting it will use paid credits if available on your account.

---

## `// PROJECT STRUCTURE`

```
orproxy/
├── proxy.js           ← main proxy server + dashboard HTML
├── keys.json          ← your API keys  [gitignored]
├── keys.example.json  ← template with placeholder keys
├── zed-settings.jsonc ← ready-to-use Zed settings with 7 free models
├── start.sh           ← background daemon launcher
├── stop.sh            ← stop background daemon
├── package.json
└── README.md
```

---

## `// TROUBLESHOOTING`

**`Error: Cannot find module 'express'`**
```bash
npm install
```

**`keys.json not found`**
```bash
cp keys.example.json keys.json
# then add your real keys
```

**Zed shows "API Error" even with proxy running**

Make sure the proxy is actually running:
```bash
curl http://localhost:3456/_status
```
And that Zed's `api_url` is exactly `http://localhost:3456/api/v1` (not `https`).

**Port 3456 already in use**
```bash
# Find what's using it
lsof -i :3456

# Or change the port in proxy.js:
const PORT = 3457;  # pick any free port
# and update api_url in Zed settings to match
```

**All keys exhausted**

Add more keys to `keys.json` and hot-reload:
```bash
kill -HUP $(cat proxy.pid)
```

---

## `// LICENSE`

```
MIT License — do whatever you want, no warranty provided.
```

---

<div align="center">

```
// BUILT FOR ZED  ·  POWERED BY OPENROUTER  ·  ZERO VENDOR LOCK-IN
```

![Made with Node.js](https://img.shields.io/badge/Made_with-Node.js-339933?style=flat-square&logo=node.js&logoColor=white)
![For Zed Editor](https://img.shields.io/badge/For-Zed_Editor-084CCF?style=flat-square)
![Free Models](https://img.shields.io/badge/Free_Models-Supported-00ff9d?style=flat-square)

</div>
