import "dotenv/config";
import http from "node:http";
import { getWebhookUrl } from "./discord.js";
import { pollIntervalMs, startPollSchedule } from "./poll_scheduler.js";
import { runSourceCycle } from "./source_cycle.js";
import { deepSources, getFastSources } from "./source_list.js";

if (process.env.NODE_ENV === "production" && (!process.env.MONGODB_URI || !getWebhookUrl())) {
  throw new Error("Set MONGODB_URI and a valid DISCORD_WEBHOOK_URL before starting the production worker.");
}

const fastInterval = pollIntervalMs(process.env.FAST_POLL_INTERVAL_MIN);
const deepInterval = pollIntervalMs(process.env.DEEP_SCRAPE_INTERVAL_MIN);
const schedules = fastInterval === deepInterval
  ? [{ name: "Job discovery", intervalMs: fastInterval, sources: () => [...getFastSources(), ...deepSources] }]
  : [
      { name: "Fast job discovery", intervalMs: fastInterval, sources: getFastSources },
      { name: "Deep job discovery", intervalMs: deepInterval, sources: () => deepSources }
    ];

// Start polling after binding the health server so a port conflict cannot leave a second bot running.
let running = [];
const server = http.createServer((req, res) => {
  if (!["/", "/healthz"].includes(req.url?.split("?")[0])) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify({
    status: "online",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    schedules: running.map(schedule => schedule.status())
  }));
});

const port = Number(process.env.PORT || "3000");
server.listen(port, "0.0.0.0", () => {
  running = schedules.map(({ name, intervalMs, sources }) => {
    console.log(`[${name}] Polling every ${intervalMs / 60_000} minutes.`);
    return startPollSchedule({
      name,
      intervalMs,
      poll: onSourcesSettled => runSourceCycle(sources(), name, { onSourcesSettled })
    });
  });
});
