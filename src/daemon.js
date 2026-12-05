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

// Global resilience handlers for network drops/transient socket errors
process.on("unhandledRejection", (reason) => {
  console.warn(`[Process Warning] Unhandled Rejection intercepted:`, reason?.message || reason);
});

process.on("uncaughtException", (err) => {
  console.error(`[Process Warning] Uncaught Exception intercepted:`, err?.message || err);
});
import { fetchATSJobs } from "./sources/ats.js";
import { fetchLinkedInJobs } from "./sources/linkedin.js";
import { fetchWellfoundJobs } from "./sources/wellfound.js";
import { fetchHNHiringJobs } from "./sources/hn_hiring.js";
import { fetchDevToJobs } from "./sources/devto_jobs.js";
import { fetchFreshersworldJobs } from "./sources/freshersworld.js";
import { fetchIndiaAggregatorJobs } from "./sources/india_aggregators.js";
import { fetchInternDoorJobs } from "./sources/interndoor.js";
import { fetchUnstopJobs } from "./sources/unstop.js";
import { fetchRemoteAPIJobs } from "./sources/remote_apis.js";
import { runPipeline } from "./pipeline.js";

// Configurable intervals via environment variables (in minutes)
const FAST_POLL_INTERVAL_MIN = parseInt(process.env.FAST_POLL_INTERVAL_MIN || "2", 10);
const DEEP_SCRAPE_INTERVAL_MIN = parseInt(process.env.DEEP_SCRAPE_INTERVAL_MIN || "15", 10);

// ── FAST INSTANT & PRIORITY SOURCES (LinkedIn #1, Unstop, ATS, InternDoor, Remote APIs — runs every ~2 mins) ─────
const fastSources = [
  { name: "LinkedIn India & NCR (Priority #1)", fn: fetchLinkedInJobs },
  { name: "Unstop Jobs & Internships (JSON API)", fn: fetchUnstopJobs },
  { name: "ATS Direct (Greenhouse, Lever & Ashby)", fn: fetchATSJobs },
  { name: "InternDoor Internships (Direct JSON)", fn: fetchInternDoorJobs },
  { name: "Remote Tech APIs (Remotive/Himalayas/Jobicy/RemoteOK)", fn: fetchRemoteAPIJobs },
  { name: "Dev.to Jobs API", fn: fetchDevToJobs },
  { name: "HN Who's Hiring API", fn: fetchHNHiringJobs },
];

// ── DEEP SCRAPING SOURCES (Heavy Indian Aggregators & Social Feeds — runs every ~15 mins) ───────────
const deepSources = [
  { name: "India Aggregators (Shine/TimesJobs/Google)", fn: fetchIndiaAggregatorJobs },
  { name: "Wellfound India (AngelList)", fn: fetchWellfoundJobs },
  { name: "Freshersworld India", fn: fetchFreshersworldJobs },
];

function withTimeout(promise, ms, name) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Timeout (${ms}ms) in ${name}`)), ms)
    )
  ]);
}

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
    const fetchResults = await Promise.allSettled(
      fastSources.map(s => withTimeout(s.fn(), 15000, s.name))
    );
    const rawJobs = [];

    fetchResults.forEach((res, idx) => {
      if (res.status === "fulfilled" && Array.isArray(res.value)) {
        if (res.value.length > 0) {
          console.log(`   └─ ✅ ${fastSources[idx].name}: ${res.value.length} jobs`);
        }
        rawJobs.push(...res.value);
      } else if (res.status === "rejected") {
        console.warn(`   └─ ⚠️ ${fastSources[idx].name}: ${res.reason?.message || res.reason}`);
      }
    });

    console.log(`⚡ [Fast Micro-Poll] Collected ${rawJobs.length} raw jobs across ${fastSources.length} instant feeds.`);
    await runPipeline(rawJobs, "Fast Micro-Poll");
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
    const fetchResults = await Promise.allSettled(
      deepSources.map(s => withTimeout(s.fn(), 45000, s.name))
    );
    const rawJobs = [];

    fetchResults.forEach((res, idx) => {
      if (res.status === "fulfilled" && Array.isArray(res.value)) {
        console.log(`   └─ ✅ ${deepSources[idx].name}: ${res.value.length} jobs`);
        rawJobs.push(...res.value);
      } else if (res.status === "rejected") {
        console.warn(`   └─ ⚠️ ${deepSources[idx].name}: ${res.reason?.message || res.reason}`);
      }
    });

    console.log(`🔍 [Deep Scrape Batch] Collected ${rawJobs.length} raw jobs across ${deepSources.length} heavy scrapers.`);
    await runPipeline(rawJobs, "Deep Scrape Batch");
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
