#!/usr/bin/env node

/**
 * OpenRouter Key Rotator Proxy for Zed Editor
 * — with live dashboard at http://localhost:3456/_dashboard
 */

const express = require("express");
const https = require("https");
const fs = require("fs");
const path = require("path");

const CONFIG_FILE = path.join(__dirname, "keys.json");
const PORT = 3456;
const ROTATE_ON_CODES = new Set([429, 402, 401]);
const MAX_LOG_ENTRIES = 200;

// ── STATE ──────────────────────────────────────
let keys = [];
let currentIndex = 0;
let keyStats = {};
// { apiKey: { used, errors, exhausted, rotations, lastUsed, models: {modelName: count} } }

let requestLog = [];
// [ { ts, keyMasked, model, status, rotated, ms } ]

let sessionStart = Date.now();
let totalRequests = 0;
let totalRotations = 0;

// ── KEY LOADING ────────────────────────────────
function loadKeys() {
  if (!fs.existsSync(CONFIG_FILE)) {
    console.error(`\n❌  keys.json not found at: ${CONFIG_FILE}`);
    console.error(`   Example:\n` + JSON.stringify({ keys: ["sk-or-v1-KEY1", "sk-or-v1-KEY2"] }, null, 2));
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  keys = raw.keys || [];
  if (keys.length === 0) { console.error("❌  No keys in keys.json"); process.exit(1); }

  keys.forEach((k) => {
    if (!keyStats[k]) keyStats[k] = { used: 0, errors: 0, exhausted: false, rotations: 0, lastUsed: null, models: {} };
  });
  console.log(`✅  Loaded ${keys.length} API key(s)`);
  printStatus();
}

process.on("SIGHUP", () => { console.log("\n🔄  Reloading keys..."); loadKeys(); });

// ── KEY HELPERS ────────────────────────────────
function currentKey() { return keys[currentIndex]; }

function maskKey(k) {
  if (!k) return "none";
  if (k.length <= 16) return k.slice(0, 6) + "...";
  return k.slice(0, 12) + "..." + k.slice(-4);
}

function keyLabel(i) { return `Key ${i + 1} (${maskKey(keys[i])})`; }

function rotateKey(reason) {
  const exhausted = currentKey();
  keyStats[exhausted].exhausted = true;
  keyStats[exhausted].rotations++;
  totalRotations++;

  let checked = 0;
  do {
    currentIndex = (currentIndex + 1) % keys.length;
    checked++;
  } while (keyStats[keys[currentIndex]].exhausted && checked < keys.length);

  if (keyStats[keys[currentIndex]].exhausted) {
    console.error("\n🚫  ALL KEYS EXHAUSTED");
    return false;
  }
  console.log(`\n🔄  Rotated [${reason}]: ${maskKey(exhausted)} → ${maskKey(currentKey())}`);
  printStatus();
  return true;
}

function printStatus() {
  console.log("\n┌─ Key Status ──────────────────────────────────────────");
  keys.forEach((k, i) => {
    const s = keyStats[k] || {};
    const active = i === currentIndex ? "▶" : " ";
    const state = s.exhausted ? "💀 exhausted" : "✅ active";
    console.log(`│ ${active} [${i + 1}] ${maskKey(k)}  |  req: ${s.used}  errors: ${s.errors}  ${state}`);
  });
  console.log("└────────────────────────────────────────────────────────\n");
}

// ── PROXY LOGIC ────────────────────────────────
function forwardRequest(method, reqPath, headers, body, model, attempt = 0) {
  return new Promise((resolve, reject) => {
    if (attempt >= keys.length) return reject(new Error("All API keys exhausted"));

    const key = currentKey();
    const startMs = Date.now();

    const outHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
      "HTTP-Referer": "http://localhost:3456",
      "X-Title": "Zed-Key-Rotator",
    };
    for (const [h, v] of Object.entries(headers)) {
      const lower = h.toLowerCase();
      if (["authorization", "host", "connection", "content-length"].includes(lower)) continue;
      outHeaders[h] = v;
    }
    const bodyBuf = body ? Buffer.from(body) : null;
    if (bodyBuf) outHeaders["Content-Length"] = bodyBuf.length;

    const req = https.request(
      { hostname: "openrouter.ai", port: 443, path: reqPath, method, headers: outHeaders },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const rawBody = Buffer.concat(chunks);
          const ms = Date.now() - startMs;

          if (ROTATE_ON_CODES.has(res.statusCode)) {
            keyStats[key].errors++;
            keyStats[key].used++;
            pushLog({ keyMasked: maskKey(key), model, status: res.statusCode, rotated: true, ms });

            try {
              const e = JSON.parse(rawBody.toString());
              console.log(`⚠️  HTTP ${res.statusCode}: ${e?.error?.message || ""}`);
            } catch {}

            const rotated = rotateKey(`HTTP ${res.statusCode}`);
            if (!rotated) return resolve({ status: res.statusCode, headers: res.headers, body: rawBody });
            return resolve(forwardRequest(method, reqPath, headers, body, model, attempt + 1));
          }

          // Success
          keyStats[key].used++;
          keyStats[key].lastUsed = new Date().toISOString();
          if (model) keyStats[key].models[model] = (keyStats[key].models[model] || 0) + 1;
          totalRequests++;
          pushLog({ keyMasked: maskKey(key), model, status: res.statusCode, rotated: false, ms });

          resolve({ status: res.statusCode, headers: res.headers, body: rawBody });
        });
      }
    );
    req.on("error", reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function pushLog(entry) {
  requestLog.unshift({ ts: new Date().toISOString(), ...entry });
  if (requestLog.length > MAX_LOG_ENTRIES) requestLog.pop();
}

// ── DASHBOARD HTML ─────────────────────────────
function buildDashboard() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ORPROXY // KEY MONITOR</title>
<script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.js"></script>
<style>
@import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@300;400;500;600;700&display=swap');

*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

:root {
  --bg:       #060608;
  --bg2:      #0d0d10;
  --bg3:      #13131a;
  --bg4:      #1a1a24;
  --c-cyan:   #00e5ff;
  --c-green:  #00ff9d;
  --c-purple: #a855f7;
  --c-red:    #ff3d5a;
  --c-amber:  #ffab00;
  --c-dim:    #3a3a52;
  --c-muted:  #5a5a7a;
  --c-text:   #c8c8e8;
  --c-bright: #eeeeff;
  --mono: 'JetBrains Mono', 'Fira Code', monospace;
  --grid: 1px solid rgba(0,229,255,0.07);
  --border-active: 1px solid rgba(0,229,255,0.35);
  --border-dim:    1px solid rgba(0,229,255,0.1);
  --scanline-opacity: 0.025;
}

html, body {
  height: 100%;
  background: var(--bg);
  color: var(--c-text);
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.5;
  overflow-x: hidden;
}

/* scanline overlay */
body::before {
  content: '';
  position: fixed;
  inset: 0;
  background: repeating-linear-gradient(
    0deg,
    transparent,
    transparent 2px,
    rgba(0,0,0,var(--scanline-opacity)) 2px,
    rgba(0,0,0,var(--scanline-opacity)) 4px
  );
  pointer-events: none;
  z-index: 9999;
}

/* ── LAYOUT ── */
.shell {
  display: grid;
  grid-template-rows: 44px 1fr;
  grid-template-columns: 220px 1fr;
  height: 100vh;
  max-height: 100vh;
  overflow: hidden;
}

/* ── TOPBAR ── */
.topbar {
  grid-column: 1 / -1;
  grid-row: 1;
  display: flex;
  align-items: center;
  gap: 0;
  border-bottom: var(--border-active);
  background: var(--bg2);
  padding: 0;
  position: relative;
  overflow: hidden;
}
.topbar::after {
  content: '';
  position: absolute;
  bottom: 0; left: 0; right: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, var(--c-cyan), transparent);
  opacity: 0.5;
}
.tb-logo {
  width: 44px; height: 44px;
  display: flex; align-items: center; justify-content: center;
  border-right: var(--border-dim);
  font-size: 18px;
  color: var(--c-cyan);
  flex-shrink: 0;
  background: var(--bg3);
  letter-spacing: -1px;
}
.tb-title {
  padding: 0 18px;
  border-right: var(--border-dim);
  height: 100%;
  display: flex; align-items: center;
  gap: 10px;
}
.tb-title .sys { font-size: 13px; font-weight: 700; color: var(--c-bright); letter-spacing: 0.12em; text-transform: uppercase; }
.tb-title .ver { font-size: 10px; color: var(--c-muted); }
.tb-meta {
  display: flex;
  align-items: center;
  gap: 0;
  margin-left: auto;
  height: 100%;
}
.tb-seg {
  padding: 0 16px;
  height: 100%;
  display: flex; align-items: center; gap: 7px;
  border-left: var(--border-dim);
  font-size: 10px;
  color: var(--c-muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.tb-seg span { color: var(--c-cyan); font-size: 11px; font-weight: 600; }
.tb-seg .dot-live { width: 6px; height: 6px; border-radius: 50%; background: var(--c-green); box-shadow: 0 0 6px var(--c-green); animation: blink 1.4s step-end infinite; }
@keyframes blink { 0%,100%{opacity:1} 50%{opacity:0.2} }
#clock { font-size: 11px; color: var(--c-cyan); font-weight: 600; letter-spacing: 0.1em; min-width: 68px; }

/* ── SIDEBAR ── */
.sidebar {
  grid-column: 1;
  grid-row: 2;
  border-right: var(--border-dim);
  background: var(--bg2);
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
}
.sidebar::-webkit-scrollbar { width: 4px; }
.sidebar::-webkit-scrollbar-track { background: transparent; }
.sidebar::-webkit-scrollbar-thumb { background: var(--c-dim); }

.sb-section { padding: 14px 14px 6px; }
.sb-label {
  font-size: 9px; text-transform: uppercase; letter-spacing: 0.14em;
  color: var(--c-muted); margin-bottom: 10px;
  display: flex; align-items: center; gap: 6px;
}
.sb-label::after { content: ''; flex: 1; height: 1px; background: var(--c-dim); }

.key-card {
  border: var(--border-dim);
  background: var(--bg3);
  padding: 10px 12px;
  margin-bottom: 6px;
  position: relative;
  cursor: default;
  transition: border-color 0.15s;
}
.key-card::before {
  content: '';
  position: absolute;
  left: 0; top: 0; bottom: 0;
  width: 2px;
  background: var(--c-dim);
  transition: background 0.15s;
}
.key-card.is-active { border-color: rgba(0,229,255,0.3); }
.key-card.is-active::before { background: var(--c-cyan); box-shadow: 0 0 8px var(--c-cyan); }
.key-card.is-exhausted { border-color: rgba(255,61,90,0.2); opacity: 0.55; }
.key-card.is-exhausted::before { background: var(--c-red); }

.kc-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
.kc-id { font-size: 10px; font-weight: 700; color: var(--c-bright); letter-spacing: 0.06em; }
.kc-status {
  font-size: 9px; text-transform: uppercase; letter-spacing: 0.08em;
  padding: 1px 6px; border: 1px solid;
}
.kc-status.st-active  { color: var(--c-cyan);  border-color: rgba(0,229,255,0.4); }
.kc-status.st-on      { color: var(--c-green); border-color: rgba(0,255,157,0.3); }
.kc-status.st-dead    { color: var(--c-red);   border-color: rgba(255,61,90,0.35); }

.kc-masked { font-size: 9px; color: var(--c-muted); margin-bottom: 8px; letter-spacing: 0.04em; }

.kc-bar-bg { height: 3px; background: var(--bg4); margin-bottom: 6px; }
.kc-bar-fill { height: 100%; transition: width 0.5s; }
.kc-bar-fill.bc-ok   { background: var(--c-cyan); box-shadow: 0 0 4px var(--c-cyan); }
.kc-bar-fill.bc-warn { background: var(--c-amber); }
.kc-bar-fill.bc-dead { background: var(--c-red); }

.kc-stats { display: flex; justify-content: space-between; font-size: 9px; color: var(--c-muted); }
.kc-stats .val { color: var(--c-text); }
.kc-stats .err { color: var(--c-red); }

/* ── MAIN CONTENT ── */
.content {
  grid-column: 2;
  grid-row: 2;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg);
}

/* tab bar */
.tabbar {
  display: flex;
  border-bottom: var(--border-dim);
  background: var(--bg2);
  flex-shrink: 0;
}
.tab {
  padding: 0 18px;
  height: 36px;
  display: flex; align-items: center;
  font-size: 10px; text-transform: uppercase; letter-spacing: 0.1em;
  color: var(--c-muted);
  cursor: pointer;
  border-right: var(--border-dim);
  border-bottom: 2px solid transparent;
  transition: all 0.15s;
  user-select: none;
}
.tab:hover { color: var(--c-text); background: var(--bg3); }
.tab.active { color: var(--c-cyan); border-bottom-color: var(--c-cyan); background: var(--bg3); }

/* panels */
.panels { flex: 1; overflow: hidden; position: relative; }
.panel { display: none; height: 100%; overflow-y: auto; padding: 16px 20px; flex-direction: column; gap: 14px; }
.panel.active { display: flex; }
.panel::-webkit-scrollbar { width: 4px; }
.panel::-webkit-scrollbar-track { background: transparent; }
.panel::-webkit-scrollbar-thumb { background: var(--c-dim); }

/* ── METRICS ROW ── */
.metrics-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
  flex-shrink: 0;
}
.mc {
  background: var(--bg2);
  border: var(--border-dim);
  padding: 12px 14px;
  position: relative;
  overflow: hidden;
}
.mc::after {
  content: '';
  position: absolute;
  top: 0; left: 0; right: 0;
  height: 1px;
  background: var(--c-cyan);
  opacity: 0.2;
}
.mc-label { font-size: 9px; text-transform: uppercase; letter-spacing: 0.12em; color: var(--c-muted); margin-bottom: 6px; }
.mc-val { font-size: 26px; font-weight: 700; letter-spacing: -1px; line-height: 1; }
.mc-val.cyan   { color: var(--c-cyan);   text-shadow: 0 0 20px rgba(0,229,255,0.4); }
.mc-val.green  { color: var(--c-green);  text-shadow: 0 0 20px rgba(0,255,157,0.3); }
.mc-val.amber  { color: var(--c-amber);  text-shadow: 0 0 20px rgba(255,171,0,0.3); }
.mc-val.red    { color: var(--c-red);    text-shadow: 0 0 20px rgba(255,61,90,0.3); }
.mc-sub { font-size: 9px; color: var(--c-muted); margin-top: 5px; }

/* ── PANEL HEADER ── */
.pnl-hdr {
  display: flex; align-items: center; gap: 10px;
  font-size: 9px; text-transform: uppercase; letter-spacing: 0.14em; color: var(--c-muted);
  flex-shrink: 0;
}
.pnl-hdr::before { content: '//'; color: var(--c-cyan); font-weight: 700; }
.pnl-hdr::after  { content: ''; flex: 1; height: 1px; background: var(--c-dim); }

/* ── CHARTS ROW ── */
.charts-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  flex-shrink: 0;
}
.chart-panel {
  background: var(--bg2);
  border: var(--border-dim);
  padding: 14px;
}
.chart-title { font-size: 9px; text-transform: uppercase; letter-spacing: 0.12em; color: var(--c-muted); margin-bottom: 12px; display: flex; align-items: center; gap: 6px; }
.chart-title span { color: var(--c-cyan); }
.chart-wrap { height: 180px; position: relative; }

/* ── LOG TABLE ── */
.log-wrap {
  background: var(--bg2);
  border: var(--border-dim);
  overflow: hidden;
  flex: 1;
  display: flex;
  flex-direction: column;
}
.log-head {
  display: grid;
  grid-template-columns: 80px 1fr 130px 54px 70px 90px;
  gap: 0;
  border-bottom: var(--border-dim);
  background: var(--bg3);
  flex-shrink: 0;
}
.log-head-cell {
  padding: 7px 10px;
  font-size: 9px; text-transform: uppercase; letter-spacing: 0.1em;
  color: var(--c-muted);
  border-right: var(--border-dim);
}
.log-head-cell:last-child { border-right: none; }
.log-body { overflow-y: auto; flex: 1; }
.log-body::-webkit-scrollbar { width: 3px; }
.log-body::-webkit-scrollbar-track { background: transparent; }
.log-body::-webkit-scrollbar-thumb { background: var(--c-dim); }
.log-row {
  display: grid;
  grid-template-columns: 80px 1fr 130px 54px 70px 90px;
  border-bottom: var(--border-dim);
  transition: background 0.1s;
}
.log-row:hover { background: var(--bg3); }
.log-row:last-child { border-bottom: none; }
.log-cell {
  padding: 6px 10px;
  font-size: 10px;
  color: var(--c-muted);
  border-right: var(--border-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.log-cell:last-child { border-right: none; }
.log-cell.c-model { color: var(--c-text); font-size: 10px; }
.log-cell.c-ok    { color: var(--c-green); font-weight: 600; }
.log-cell.c-err   { color: var(--c-red); font-weight: 600; }
.log-cell.c-rot   { color: var(--c-amber); }
.log-empty { padding: 30px 16px; text-align: center; color: var(--c-muted); font-size: 10px; }

/* ── BOTTOM STATUS BAR ── */
.statusbar {
  grid-column: 1 / -1;
  height: 24px;
  background: var(--bg3);
  border-top: var(--border-dim);
  display: flex;
  align-items: center;
  padding: 0 14px;
  gap: 20px;
  font-size: 9px;
  color: var(--c-muted);
  letter-spacing: 0.06em;
  flex-shrink: 0;
  position: relative;
}
.statusbar::before {
  content: '';
  position: absolute;
  top: 0; left: 0; right: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(0,229,255,0.15), transparent);
}
.sb-item { display: flex; align-items: center; gap: 5px; }
.sb-item .k { color: var(--c-muted); text-transform: uppercase; }
.sb-item .v { color: var(--c-cyan); }
.sb-item .v.green { color: var(--c-green); }
.sb-item .v.red   { color: var(--c-red); }
.sb-sep { color: var(--c-dim); }
</style>
</head>
<body>

<div class="shell">

  <!-- TOPBAR -->
  <header class="topbar">
    <div class="tb-logo">[⟳]</div>
    <div class="tb-title">
      <div class="sys">ORPROXY</div>
      <div class="ver">KEY ROTATION DAEMON v2.0 // PORT ${PORT}</div>
    </div>
    <div class="tb-meta">
      <div class="tb-seg"><span id="clock">00:00:00</span></div>
      <div class="tb-seg"><div class="dot-live"></div>LIVE &nbsp;<span id="hdr-interval">3s</span></div>
      <div class="tb-seg">TARGET <span>openrouter.ai</span></div>
      <div class="tb-seg">UPSTREAM <span>443/TLS</span></div>
    </div>
  </header>

  <!-- SIDEBAR -->
  <aside class="sidebar" id="sidebar">
    <div class="sb-section">
      <div class="sb-label">API Keys</div>
      <div id="key-cards"><!-- injected --></div>
    </div>
  </aside>

  <!-- MAIN CONTENT -->
  <div class="content">
    <nav class="tabbar">
      <div class="tab active" data-tab="overview">Overview</div>
      <div class="tab" data-tab="log">Request Log</div>
      <div class="tab" data-tab="charts">Analytics</div>
    </nav>

    <div class="panels">

      <!-- OVERVIEW PANEL -->
      <div class="panel active" id="tab-overview">
        <div class="metrics-row" id="metrics-row"><!-- injected --></div>
        <div class="pnl-hdr">Key Usage</div>
        <div id="key-bars"><!-- injected --></div>
        <div class="pnl-hdr">Recent Requests</div>
        <div class="log-wrap" style="max-height:260px">
          <div class="log-head">
            <div class="log-head-cell">Time</div>
            <div class="log-head-cell">Model</div>
            <div class="log-head-cell">Key</div>
            <div class="log-head-cell">Status</div>
            <div class="log-head-cell">Latency</div>
            <div class="log-head-cell">Event</div>
          </div>
          <div class="log-body" id="log-mini"><!-- injected --></div>
        </div>
      </div>

      <!-- LOG PANEL -->
      <div class="panel" id="tab-log">
        <div class="pnl-hdr">Full Request Log</div>
        <div class="log-wrap" style="flex:1">
          <div class="log-head">
            <div class="log-head-cell">Time</div>
            <div class="log-head-cell">Model</div>
            <div class="log-head-cell">Key</div>
            <div class="log-head-cell">Status</div>
            <div class="log-head-cell">Latency</div>
            <div class="log-head-cell">Event</div>
          </div>
          <div class="log-body" id="log-full"><!-- injected --></div>
        </div>
      </div>

      <!-- CHARTS PANEL -->
      <div class="panel" id="tab-charts">
        <div class="pnl-hdr">Analytics</div>
        <div class="charts-row">
          <div class="chart-panel">
            <div class="chart-title">REQUESTS <span>&amp;</span> ERRORS PER KEY</div>
            <div class="chart-wrap"><canvas id="barChart"></canvas></div>
          </div>
          <div class="chart-panel">
            <div class="chart-title">REQUEST <span>SHARE</span></div>
            <div class="chart-wrap"><canvas id="donutChart"></canvas></div>
          </div>
        </div>
        <div class="charts-row">
          <div class="chart-panel">
            <div class="chart-title">KEY <span>HEALTH</span></div>
            <div id="key-health-table" style="font-size:10px;color:var(--c-text)"><!-- injected --></div>
          </div>
          <div class="chart-panel">
            <div class="chart-title">SESSION <span>INFO</span></div>
            <div id="session-info" style="font-size:10px;color:var(--c-text);line-height:2"><!-- injected --></div>
          </div>
        </div>
      </div>

    </div>
  </div>

  <!-- STATUS BAR (full width below sidebar+content) -->
  <footer class="statusbar" id="statusbar">
    <div class="sb-item"><span class="k">status</span><span class="v green" id="sb-status">ONLINE</span></div>
    <div class="sb-sep">|</div>
    <div class="sb-item"><span class="k">active key</span><span class="v" id="sb-activekey">—</span></div>
    <div class="sb-sep">|</div>
    <div class="sb-item"><span class="k">total req</span><span class="v" id="sb-total">0</span></div>
    <div class="sb-sep">|</div>
    <div class="sb-item"><span class="k">rotations</span><span class="v" id="sb-rot">0</span></div>
    <div class="sb-sep">|</div>
    <div class="sb-item"><span class="k">uptime</span><span class="v" id="sb-uptime">—</span></div>
    <div style="margin-left:auto" class="sb-item"><span class="k">REFRESH</span><span class="v">3s</span></div>
  </footer>

</div>

<script>
const MAX_BAR = 50;

// ── clock
function tickClock() {
  const n = new Date();
  document.getElementById('clock').textContent =
    String(n.getHours()).padStart(2,'0') + ':' +
    String(n.getMinutes()).padStart(2,'0') + ':' +
    String(n.getSeconds()).padStart(2,'0');
}
tickClock(); setInterval(tickClock, 1000);

// ── tabs
document.querySelectorAll('.tab').forEach(t => {
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    document.getElementById('tab-' + t.dataset.tab).classList.add('active');
  });
});

// ── helpers
function fmt(n) { return (n ?? 0).toLocaleString(); }
function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return String(d.getHours()).padStart(2,'0') + ':' +
         String(d.getMinutes()).padStart(2,'0') + ':' +
         String(d.getSeconds()).padStart(2,'0');
}
function age(iso) {
  if (!iso) return '—';
  const s = Math.floor((Date.now() - new Date(iso)) / 1000);
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s/60) + 'm';
  return Math.floor(s/3600) + 'h';
}
function uptimeFmt(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s/60) + 'm ' + (s%60) + 's';
  return Math.floor(s/3600) + 'h ' + Math.floor((s%3600)/60) + 'm';
}
function barColor(k, i, currentIndex) {
  if (k.exhausted) return '#ff3d5a';
  if (i === currentIndex) return '#00e5ff';
  return '#00ff9d';
}

// ── key cards (sidebar)
function renderSidebar(d) {
  const html = d.keys.map((k, i) => {
    const pct = Math.min(100, Math.round((k.used / MAX_BAR) * 100));
    const isCurrent = i === d.currentIndex;
    const cls = k.exhausted ? 'is-exhausted' : isCurrent ? 'is-active' : '';
    const stCls = k.exhausted ? 'st-dead' : isCurrent ? 'st-active' : 'st-on';
    const stLbl = k.exhausted ? 'DEAD' : isCurrent ? 'ACTIVE' : 'STANDBY';
    const barCls = k.exhausted ? 'bc-dead' : pct > 80 ? 'bc-warn' : 'bc-ok';
    return \`<div class="key-card \${cls}">
      <div class="kc-head">
        <span class="kc-id">KEY_\${String(i+1).padStart(2,'0')}</span>
        <span class="kc-status \${stCls}">\${stLbl}</span>
      </div>
      <div class="kc-masked">\${k.masked}</div>
      <div class="kc-bar-bg"><div class="kc-bar-fill \${barCls}" style="width:\${pct}%"></div></div>
      <div class="kc-stats">
        <span>\${k.used}/<span class="val">\${MAX_BAR}</span></span>
        <span>\${k.errors > 0 ? '<span class=\\"err\\">' + k.errors + ' ERR</span>' : '0 ERR'}</span>
        <span>\${age(k.lastUsed)}</span>
      </div>
    </div>\`;
  }).join('');
  document.getElementById('key-cards').innerHTML = html;
}

// ── metrics
function renderMetrics(d) {
  const activeKeys = d.keys.filter(k => !k.exhausted).length;
  const exhausted = d.keys.length - activeKeys;
  document.getElementById('metrics-row').innerHTML = \`
    <div class="mc">
      <div class="mc-label">// Total Requests</div>
      <div class="mc-val cyan">\${fmt(d.totalRequests)}</div>
      <div class="mc-sub">across all keys</div>
    </div>
    <div class="mc">
      <div class="mc-label">// Active Keys</div>
      <div class="mc-val \${exhausted > 0 ? 'amber' : 'green'}">\${activeKeys}<span style="font-size:14px;opacity:.5"> / \${d.keys.length}</span></div>
      <div class="mc-sub">\${exhausted > 0 ? exhausted + ' exhausted' : 'all healthy'}</div>
    </div>
    <div class="mc">
      <div class="mc-label">// Key Rotations</div>
      <div class="mc-val \${d.totalRotations > 0 ? 'amber' : 'cyan'}">\${fmt(d.totalRotations)}</div>
      <div class="mc-sub">auto-switches</div>
    </div>
    <div class="mc">
      <div class="mc-label">// Uptime</div>
      <div class="mc-val cyan" style="font-size:18px;padding-top:4px">\${uptimeFmt(Date.now() - d.sessionStart)}</div>
      <div class="mc-sub">since \${fmtTime(new Date(d.sessionStart).toISOString())}</div>
    </div>\`;
}

// ── key bars (overview)
function renderKeyBars(d) {
  const rows = d.keys.map((k, i) => {
    const pct = Math.min(100, Math.round((k.used / MAX_BAR) * 100));
    const isCurrent = i === d.currentIndex;
    const color = barColor(k, i, d.currentIndex);
    const stLbl = k.exhausted ? 'DEAD' : isCurrent ? '▶ ACTIVE' : 'STANDBY';
    return \`
    <div style="display:grid;grid-template-columns:90px 1fr 60px 60px 80px;gap:0;align-items:center;border-bottom:1px solid rgba(0,229,255,0.06);padding:7px 0;font-size:10px;">
      <div style="color:\${color};font-weight:700;letter-spacing:.06em">KEY_\${String(i+1).padStart(2,'0')}</div>
      <div style="padding:0 12px">
        <div style="display:flex;justify-content:space-between;color:var(--c-muted);font-size:9px;margin-bottom:3px"><span>\${k.used} / \${MAX_BAR}</span><span>\${pct}%</span></div>
        <div style="height:3px;background:var(--bg4)"><div style="height:100%;width:\${pct}%;background:\${color};box-shadow:0 0 6px \${color}88;transition:width .5s"></div></div>
      </div>
      <div style="text-align:right;color:\${k.errors>0?'var(--c-red)':'var(--c-muted)'}">\${k.errors} err</div>
      <div style="text-align:right;color:var(--c-muted)">\${age(k.lastUsed)}</div>
      <div style="text-align:right;color:\${color};font-size:9px;letter-spacing:.08em">\${stLbl}</div>
    </div>\`;
  }).join('');
  document.getElementById('key-bars').innerHTML = \`<div style="background:var(--bg2);border:var(--border-dim);padding:10px 14px">\${rows}</div>\`;
}

// ── log rows
function buildLogRows(entries, limit) {
  if (!entries || entries.length === 0) return \`<div class="log-empty">[ NO REQUESTS YET — AWAITING ZED INPUT ]</div>\`;
  return entries.slice(0, limit).map(e => {
    const ok = e.status >= 200 && e.status < 300;
    return \`<div class="log-row">
      <div class="log-cell">\${fmtTime(e.ts)}</div>
      <div class="log-cell c-model">\${e.model || '—'}</div>
      <div class="log-cell">\${e.keyMasked}</div>
      <div class="log-cell \${ok ? 'c-ok' : 'c-err'}">\${e.status}</div>
      <div class="log-cell">\${e.ms}ms</div>
      <div class="log-cell \${e.rotated ? 'c-rot' : ''}">\${e.rotated ? '⚡ KEY ROTATED' : '—'}</div>
    </div>\`;
  }).join('');
}

// ── analytics tab
function renderAnalyticsExtras(d) {
  const healthHtml = d.keys.map((k, i) => {
    const pct = Math.min(100, Math.round((k.used / MAX_BAR) * 100));
    const color = barColor(k, i, d.currentIndex);
    return \`<div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid rgba(0,229,255,0.06);font-size:10px">
      <span style="color:\${color}">KEY_\${String(i+1).padStart(2,'0')}</span>
      <span style="color:var(--c-muted)">\${k.masked}</span>
      <span>\${k.used} req</span>
      <span style="color:\${k.errors>0?'var(--c-red)':'var(--c-muted)'}">\${k.errors} err</span>
      <span style="color:var(--c-muted)">\${pct}%</span>
    </div>\`;
  }).join('');
  document.getElementById('key-health-table').innerHTML = healthHtml;

  document.getElementById('session-info').innerHTML = \`
    <div style="display:flex;justify-content:space-between"><span style="color:var(--c-muted)">PROXY PORT</span><span style="color:var(--c-cyan)">${PORT}</span></div>
    <div style="display:flex;justify-content:space-between"><span style="color:var(--c-muted)">SESSION START</span><span>\${fmtTime(new Date(d.sessionStart).toISOString())}</span></div>
    <div style="display:flex;justify-content:space-between"><span style="color:var(--c-muted)">UPTIME</span><span>\${uptimeFmt(Date.now() - d.sessionStart)}</span></div>
    <div style="display:flex;justify-content:space-between"><span style="color:var(--c-muted)">TOTAL REQUESTS</span><span style="color:var(--c-cyan)">\${fmt(d.totalRequests)}</span></div>
    <div style="display:flex;justify-content:space-between"><span style="color:var(--c-muted)">KEY ROTATIONS</span><span style="color:\${d.totalRotations>0?'var(--c-amber)':'var(--c-green)'}">\${d.totalRotations}</span></div>
    <div style="display:flex;justify-content:space-between"><span style="color:var(--c-muted)">KEY LIMIT</span><span>\${MAX_BAR} req/key</span></div>
  \`;
}

// ── status bar
function renderStatusBar(d) {
  const activeKeys = d.keys.filter(k => !k.exhausted).length;
  document.getElementById('sb-status').textContent = activeKeys > 0 ? 'ONLINE' : 'ALL KEYS DEAD';
  document.getElementById('sb-status').className = 'v ' + (activeKeys > 0 ? 'green' : 'red');
  document.getElementById('sb-activekey').textContent = d.keys[d.currentIndex]?.masked || '—';
  document.getElementById('sb-total').textContent = fmt(d.totalRequests);
  document.getElementById('sb-rot').textContent = d.totalRotations;
  document.getElementById('sb-uptime').textContent = uptimeFmt(Date.now() - d.sessionStart);
}

// ── charts
let barChart, donutChart;
function updateCharts(d) {
  const labels = d.keys.map((_, i) => 'KEY_' + String(i+1).padStart(2,'0'));
  const usedData = d.keys.map(k => k.used);
  const errData  = d.keys.map(k => k.errors);
  const colors   = d.keys.map((k, i) => barColor(k, i, d.currentIndex));

  const gridColor  = 'rgba(0,229,255,0.05)';
  const tickColor  = '#5a5a7a';

  if (!barChart) {
    const ctx = document.getElementById('barChart');
    if (!ctx) return;
    barChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'Requests', data: usedData, backgroundColor: colors, borderRadius: 0, borderWidth: 0 },
          { label: 'Errors',   data: errData,  backgroundColor: '#ff3d5a66', borderRadius: 0, borderWidth: 0 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { color: gridColor }, ticks: { color: tickColor, font: { family: 'JetBrains Mono', size: 10 } } },
          y: { grid: { color: gridColor }, ticks: { color: tickColor, font: { family: 'JetBrains Mono', size: 10 }, stepSize: 1 }, beginAtZero: true }
        }
      }
    });
  } else {
    barChart.data.datasets[0].data = usedData;
    barChart.data.datasets[0].backgroundColor = colors;
    barChart.data.datasets[1].data = errData;
    barChart.update('none');
  }

  if (!donutChart) {
    const ctx2 = document.getElementById('donutChart');
    if (!ctx2) return;
    donutChart = new Chart(ctx2, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [{ data: usedData.map(v => v || 0), backgroundColor: ['#00e5ff','#00ff9d','#ffab00','#ff3d5a','#a855f7','#38bdf8'], borderWidth: 0, hoverOffset: 4 }]
      },
      options: {
        responsive: true, maintainAspectRatio: false, cutout: '68%',
        plugins: {
          legend: { position: 'bottom', labels: { color: tickColor, padding: 12, font: { family: 'JetBrains Mono', size: 10 }, boxWidth: 10 } }
        }
      }
    });
  } else {
    donutChart.data.datasets[0].data = usedData;
    donutChart.update('none');
  }
}

// ── main render loop
async function render() {
  try {
    const d = await fetch('/_api/stats').then(r => r.json());
    renderSidebar(d);
    renderMetrics(d);
    renderKeyBars(d);
    document.getElementById('log-mini').innerHTML = buildLogRows(d.log, 8);
    document.getElementById('log-full').innerHTML = buildLogRows(d.log, 200);
    renderAnalyticsExtras(d);
    renderStatusBar(d);
    updateCharts(d);
  } catch(e) {
    document.getElementById('sb-status').textContent = 'FETCH ERR';
    document.getElementById('sb-status').className = 'v red';
  }
}

render();
setInterval(render, 3000);
</script>
</body>
</html>`;
}

// ── EXPRESS SERVER ─────────────────────────────
const app = express();
app.use(express.raw({ type: "*/*", limit: "50mb" }));

// Dashboard
app.get("/_dashboard", (req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.send(buildDashboard());
});

// JSON stats API (used by dashboard)
app.get("/_api/stats", (req, res) => {
  res.json({
    sessionStart,
    totalRequests,
    totalRotations,
    currentIndex,
    keys: keys.map((k, i) => ({
      masked: maskKey(k),
      used: keyStats[k]?.used || 0,
      errors: keyStats[k]?.errors || 0,
      exhausted: keyStats[k]?.exhausted || false,
      lastUsed: keyStats[k]?.lastUsed || null,
      models: keyStats[k]?.models || {},
    })),
    log: requestLog,
  });
});

// Legacy JSON status
app.get("/_status", (req, res) => {
  res.json({
    port: PORT,
    totalRequests,
    totalRotations,
    activeKey: maskKey(currentKey()),
    keys: keys.map((k, i) => ({ label: keyLabel(i), ...keyStats[k] })),
  });
});

// Catch-all proxy (Express 5 requires named wildcard)
app.all("/{*path}", async (req, res) => {
  try {
    const bodyStr = req.body && req.body.length > 0 ? req.body.toString("utf8") : null;
    const model = (() => { try { return JSON.parse(bodyStr)?.model || "?"; } catch { return "?"; } })();
    console.log(`→  ${req.method} ${req.path}  model=${model}  key=${maskKey(currentKey())}`);

    const result = await forwardRequest(
      req.method,
      req.path + (req.url.includes("?") ? "?" + req.url.split("?")[1] : ""),
      req.headers,
      bodyStr,
      model
    );

    res.status(result.status);
    for (const [h, v] of Object.entries(result.headers)) {
      if (h.toLowerCase() === "transfer-encoding") continue;
      res.setHeader(h, v);
    }
    res.end(result.body);
  } catch (err) {
    console.error("❌  Proxy error:", err.message);
    res.status(502).json({ error: { message: err.message } });
  }
});

// ── START ──────────────────────────────────────
loadKeys();
app.listen(PORT, "127.0.0.1", () => {
  console.log(`\n🚀  Proxy running on http://localhost:${PORT}`);
  console.log(`   📊  Dashboard: http://localhost:${PORT}/_dashboard`);
  console.log(`   📡  Stats API: http://localhost:${PORT}/_api/stats`);
  console.log(`\n   Point Zed api_url to: http://localhost:${PORT}/api/v1\n`);
});
