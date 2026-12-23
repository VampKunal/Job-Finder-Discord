/**
 * Discord Webhook Push Notification Module v2 — India-Fresher-First
 * Now includes Real-Time Freshness Badges (<1h / <24h) & Discord Relative Timestamps
 */

import { getEligibilityLabel, getReportedLocation } from "./filter.js";
import { getCompensation, getPostingTime } from "./job_facts.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function getWebhookUrl() {
  const url = URL.parse(process.env.DISCORD_WEBHOOK_URL || "");
  if (url?.protocol !== "https:") return null;
  url.searchParams.set("wait", "true");
  return url;
}

export function buildDiscordPayload(job, score, firstSeenAt) {
  const color = score.maxScore >= 8 ? 0x00cc66 : score.maxScore >= 6 ? 0xffcc00 : 0xff6644;
  const candidates = Array.isArray(score.candidates) ? score.candidates : [];
  const embed = {
    url: job.link,
    description: `🎯 **Favored For:** ${score.bestMatch}\n💡 ${score.favoredReason}`,
    color,
    fields: candidates.map(candidate => ({
      name: `👤 ${candidate.name} — ${candidate.score}/10`,
      value: `🎯 **Match:** ${candidate.reason || "N/A"}`,
      inline: false
    })),
    footer: { text: `Job Bot v2 | India & Delhi-NCR Priority${job.id ? ` | ID: ${job.id}` : ""}` }
  };
  return refreshDiscordFacts(job, { embeds: [embed] }, firstSeenAt);
}

const JOB_FIELDS = new Set(["💰 Stipend / Salary", "💰 Pay", "📍 Location", "🏷️ Source", "📅 Posted", "👀 First seen"]);

export function refreshDiscordFacts(job, payload, firstSeenAt) {
  const embed = { ...payload.embeds[0] };
  const emoji = embed.color === 0x00cc66 ? "🟢" : embed.color === 0xffcc00 ? "🟡" : "🔴";
  const posting = getPostingTime(job);
  const age = posting ? Date.now() - posting.timestamp : Infinity;
  let badge = "";
  let posted = "Unknown";
  delete embed.timestamp;
  if (posting?.dateOnly) {
    posted = posting.value;
  } else if (posting) {
    badge = age <= 3_600_000 ? "⚡ [JUST POSTED] " : age <= 3 * 3_600_000 ? "✨ [NEW] " : "";
    posted = `<t:${Math.floor(posting.timestamp / 1000)}:R>`;
    embed.timestamp = posting.value;
  }

  embed.title = `${emoji} ${badge}[${getEligibilityLabel(job)}] ${job.title} @ ${job.company}`;
  embed.fields = (embed.fields || []).filter(field => !JOB_FIELDS.has(field.name)).map(field => ({
    ...field,
    value: field.value.replace(/^.*\*\*Status:\*\*[^\n]*\n/, "").replace(/\. Status: [^.]+\.$/, ".")
  }));
  const pay = getCompensation(job);
  if (pay.status !== "paid") embed.description = embed.description?.replace(/\s*\[🏠💰 Remote Paid\]/g, "");
  embed.fields.push(
    { name: "📍 Location", value: getReportedLocation(job) || getEligibilityLabel(job), inline: true },
    { name: "🏷️ Source", value: job.source || "Web", inline: true },
    { name: "💰 Pay", value: pay.label, inline: true },
    { name: "📅 Posted", value: posted, inline: true }
  );
  const discovered = firstSeenAt && new Date(firstSeenAt).getTime();
  if (Number.isFinite(discovered)) {
    embed.fields.push({ name: "👀 First seen", value: `<t:${Math.floor(discovered / 1000)}:R>`, inline: true });
  }
  return { ...payload, embeds: [embed] };
}

async function sendOnce(webhookUrl, body) {
  let response;
  try {
    response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(10_000)
    });
  } catch (error) {
    const code = error.cause?.code;
    if (["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"].includes(code)) {
      return { state: "retry", reason: code };
    }
    return { state: "uncertain", reason: "connection ended without confirmation" };
  }

  if (response.ok) {
    const message = await response.json().catch(() => null);
    if (typeof message?.id === "string" && message.id) {
      return { state: "sent", messageId: message.id };
    }
    return { state: "uncertain", reason: "Discord did not return a message ID" };
  }

  const reason = `HTTP ${response.status}`;
  const retryHeader = response.headers.get("Retry-After");
  const retryAfterMs = retryHeader === null ? NaN : Number(retryHeader) * 1000;
  if (response.status === 429) {
    const rateLimit = await response.json().catch(() => null);
    const bodyDelay = Number(rateLimit?.retry_after) * 1000;
    const delay = Math.max(Number.isFinite(bodyDelay) ? bodyDelay : 0, Number.isFinite(retryAfterMs) ? retryAfterMs : 0);
    return { state: "retry", reason, retryAfterMs: delay > 0 ? delay : 2000 };
  }

  await response.body?.cancel().catch(() => {});
  if (response.status >= 500) return { state: "retry", reason, retryAfterMs };
  return { state: "rejected", reason };
}

export async function pushToDiscord(webhookUrl, payload) {
  const body = JSON.stringify(payload);
  for (let attempt = 1; ; attempt++) {
    const outcome = await sendOnce(webhookUrl, body);
    if (outcome.state !== "retry") return outcome;

    const delay = Math.max(250 * 2 ** (attempt - 1), outcome.retryAfterMs || 0);
    if (attempt === 3 || delay > 3000) return { ...outcome, retryAfterMs: delay };
    console.warn(`[Discord] ${outcome.reason}. Retrying in ${delay}ms.`);
    await sleep(delay);
  }
}
