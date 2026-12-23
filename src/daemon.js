/**
 * Hybrid 24/7 Continuous Daemon for Job Discovery Bot v2
 * 
 * Features:
 *  - Micro-polling (Fast Cycle): Queries lightweight JSON APIs, RSS feeds & ATS every X minutes (default: 3 mins)
 *  - Deep Scraping (Batch Cycle): Runs heavy HTML scrapers & social aggregators every Y minutes (default: 60 mins)
 *  - Built-in HTTP Health Check Server: Prevents free cloud hosts (Render Web Service) from sleeping
 */

import "dotenv/config";
import http from "http";
import { runSourceCycle } from "./source_cycle.js";
import { deepSources, getFastSources } from "./source_list.js";

// Global resilience handlers for network drops/transient socket errors
process.on("unhandledRejection", (reason) => {
  console.warn(`[Process Warning] Unhandled Rejection intercepted:`, reason?.message || reason);
});

process.on("uncaughtException", (err) => {
  console.error(`[Process Warning] Uncaught Exception intercepted:`, err?.message || err);
});

// Configurable intervals via environment variables (in minutes)
const FAST_POLL_INTERVAL_MIN = parseInt(process.env.FAST_POLL_INTERVAL_MIN || "2", 10);
const DEEP_SCRAPE_INTERVAL_MIN = parseInt(process.env.DEEP_SCRAPE_INTERVAL_MIN || "15", 10);

let isFastCycleRunning = false;
let isDeepCycleRunning = false;

// ── Built-in HTTP Health Check Server ────────────────────────────────
const PORT = process.env.PORT || 3000;
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({
    status: "online",
    service: "Job Discovery Bot v2 Daemon",
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  }));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`🌐 [HTTP Server] Health check server active on 0.0.0.0:${PORT}`);
});

async function runFastCycle() {
  if (isFastCycleRunning) {
    console.log(`⚡ [Fast Micro-Poll] Skip: previous poll still running.`);
    return;
  }
  isFastCycleRunning = true;
  const startTime = new Date();
  console.log(`\n⚡ [Fast Micro-Poll] Started at ${startTime.toLocaleTimeString()}`);

  const cycleTimeout = setTimeout(() => {
    console.warn(`⚡ [Fast Micro-Poll Warning] Cycle exceeded safety limit (5 mins). Forcing lock reset.`);
    isFastCycleRunning = false;
  }, 5 * 60 * 1000);

  try {
    await runSourceCycle(getFastSources(), "Fast Micro-Poll");
  } catch (err) {
    console.error(`⚡ [Fast Micro-Poll Error]`, err.message);
  } finally {
    clearTimeout(cycleTimeout);
    isFastCycleRunning = false;
  }
}

async function runDeepCycle() {
  if (isDeepCycleRunning) {
    console.log(`🔍 [Deep Scrape Batch] Skip: previous batch still running.`);
    return;
  }
  isDeepCycleRunning = true;
  const startTime = new Date();
  console.log(`\n🔍 [Deep Scrape Batch] Started at ${startTime.toLocaleTimeString()}`);

  const cycleTimeout = setTimeout(() => {
    console.warn(`🔍 [Deep Scrape Batch Warning] Cycle exceeded safety limit (15 mins). Forcing lock reset.`);
    isDeepCycleRunning = false;
  }, 15 * 60 * 1000);

  try {
    await runSourceCycle(deepSources, "Deep Scrape Batch");
  } catch (err) {
    console.error(`🔍 [Deep Scrape Batch Error]`, err.message);
  } finally {
    clearTimeout(cycleTimeout);
    isDeepCycleRunning = false;
  }
}

async function startDaemon() {
  console.log(`====================================================`);
  console.log(`🚀 [Job Bot Daemon] Starting 24/7 Hybrid Continuous Engine`);
  console.log(`⏱️  Fast Micro-Poll Interval : Every ${FAST_POLL_INTERVAL_MIN} minutes`);
  console.log(`⏱️  Deep Scrape Batch Interval : Every ${DEEP_SCRAPE_INTERVAL_MIN} minutes`);
  console.log(`====================================================\n`);

  // Start continuous interval timers immediately
  setInterval(() => runFastCycle().catch(err => console.error(`[Fast Cycle Error]`, err)), FAST_POLL_INTERVAL_MIN * 60 * 1000);
  setInterval(() => runDeepCycle().catch(err => console.error(`[Deep Cycle Error]`, err)), DEEP_SCRAPE_INTERVAL_MIN * 60 * 1000);

  // Trigger initial cycles asynchronously without blocking timer setup
  runFastCycle().catch(err => console.error(`[Fast Init Error]`, err));
  runDeepCycle().catch(err => console.error(`[Deep Init Error]`, err));
}

startDaemon().catch((err) => {
  console.error(`[Daemon Fatal Error]`, err);
  process.exit(1);
});
