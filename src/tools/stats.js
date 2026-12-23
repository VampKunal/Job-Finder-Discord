import "dotenv/config";
import { MongoClient } from "mongodb";
import { loadProfiles } from "../score.js";
import { getSourceStates } from "../source_state.js";

export async function getBotStats() {
  const profiles = loadProfiles();
  let seenJobsCount = 0;
  let deliverySummary;
  let sourceStates = [];

  if (process.env.MONGODB_URI) {
    let client;
    try {
      client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 4000 });
      await client.connect();
      const db = client.db(process.env.MONGODB_DB_NAME || "job_bot");
      const [seenKeys, summaries, sources] = await Promise.all([
        db.collection("seen_jobs").countDocuments(),
        db.collection("discord_deliveries").aggregate([
          { $match: { state: "sent", confirmedAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }, deliveryMs: { $type: "number" } } },
          { $group: { _id: null, count: { $sum: 1 }, averageMs: { $avg: "$deliveryMs" }, slowestMs: { $max: "$deliveryMs" } } }
        ]).toArray(),
        db.collection("source_status").find({}, { projection: { provider: 1, status: 1, lastSuccessAt: 1 } }).toArray()
      ]);
      seenJobsCount = seenKeys;
      deliverySummary = summaries[0];
      sourceStates = sources;
    } catch (e) {
      console.warn(`[Stats] Error querying stats: ${e.message}`);
    } finally {
      if (client) await client.close().catch(() => {});
    }
  } else {
    try { sourceStates = [...(await getSourceStates()).values()]; }
    catch (error) { console.warn(`[Stats] Error reading source health: ${error.message}`); }
  }

  const candidateNames = profiles.map(p => p.name).join(", ");
  const deliveryLatency = deliverySummary
    ? `• **Discovery to Discord, last 24h** — ${(deliverySummary.averageMs / 1000).toFixed(1)}s average, ${(deliverySummary.slowestMs / 1000).toFixed(1)}s slowest across ${deliverySummary.count} confirmations`
    : "• **Discovery to Discord, last 24h** — No confirmed timings available";
  const failures = sourceStates.filter(source => source.status === "failed");
  const catchingUp = sourceStates.filter(source => source.status === "catching_up").length;
  const sourceHealth = `• **Source health** — ${sourceStates.length} tracked, ${failures.length} failed on their latest poll, ${catchingUp} catching up`;
  const coverage = ["LinkedIn", "Unstop"].map(provider => {
    const entries = sourceStates.filter(source => source.provider === provider);
    const latest = Math.max(0, ...entries.map(source => new Date(source.lastSuccessAt || 0).getTime()));
    const last = latest ? `<t:${Math.floor(latest / 1000)}:R>` : "none recorded";
    return `• **${provider}** — Latest successful fetch ${last}, ${entries.filter(source => source.status === "failed").length}/${entries.length} searches or feeds failing`;
  }).join("\n");

  return `📊 **Job Bot System Statistics**
• **Processed & Deduplicated Jobs**: ${seenJobsCount} listings tracked
${deliveryLatency}
• **Active Candidates**: ${profiles.length} (${candidateNames})
${sourceHealth}
${coverage}
• **Database Store**: MongoDB Atlas (512MB Free Tier, Unlimited Queries)
• **LLM Scoring Engine**: Groq Llama-3.1 8B Instant / Gemini Fallback
• **Fast Polling Interval**: Every ${process.env.FAST_POLL_INTERVAL_MIN || 3} mins`;
}
