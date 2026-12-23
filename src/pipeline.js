/**
 * Shared Processing Pipeline for Job Discovery Bot v2
 * Queues eligible jobs and delivers clear matches independently of standard scoring.
 */

import { filterJobs, isDelhiNCRLocation, isLocationEligible, isRemotePaidJob } from "./filter.js";
import { markJobsAsSeen } from "./dedup.js";
import { getCompensation, getPostingTime } from "./job_facts.js";
import { beginDelivery, claimDelivery, enqueueDeliveries, finishDelivery, listReadyDeliveries, releaseClaim, skipDelivery } from "./deliveries.js";
import { loadProfiles, scoreClearMatch, scoreJobForCandidates } from "./score.js";
import { buildDiscordPayload, getWebhookUrl, pushToDiscord, refreshDiscordFacts } from "./discord.js";

function computePriorityScore(job, now) {
  const posting = getPostingTime(job, now);
  const timeMs = posting?.timestamp || 0;
  const ageHours = posting ? Math.max(posting.dateOnly ? 24 : 0, (now - timeMs) / 3_600_000) : Infinity;

  let priority = 0;
  const srcLower = (job.source || "").toLowerCase();
  if (srcLower.includes("linkedin")) priority += 30;
  if (isDelhiNCRLocation(job)) priority += 25;
  else if (isRemotePaidJob(job)) priority += 20;

  // Freshness boost: <1h -> +50, <3h -> +35, <12h -> +20, <24h -> +10
  if (ageHours <= 1) priority += 50;
  else if (ageHours <= 3) priority += 35;
  else if (ageHours <= 12) priority += 20;
  else if (ageHours <= 24) priority += 10;

  return { priority, timeMs };
}

async function sendDelivery(webhookUrl, { _id: id, job, payload, firstSeenAt, scoringMethod }) {
  const started = performance.now();
  const outcome = await pushToDiscord(webhookUrl, payload);
  if (outcome.state === "sent") {
    outcome.confirmedAt = new Date();
    outcome.deliveryMs = Math.max(0, outcome.confirmedAt - firstSeenAt);
    outcome.webhookMs = Math.round(performance.now() - started);
    outcome.source = job.source || "Web";
  }
  try {
    await finishDelivery(id, outcome);
  } catch (error) {
    console.error(`[Discord] Delivery ${id} could not record outcome ${outcome.state}. Check it before resending.`);
    throw error;
  }

  if (outcome.state === "sent") {
    console.log(`[Discord] Posted "${job.title}" as message ${outcome.messageId} | source=${outcome.source} | scoring=${scoringMethod || "unknown"} | discovery_to_delivery_ms=${outcome.deliveryMs} | webhook_ms=${outcome.webhookMs}`);
    await markJobsAsSeen([job]);
    return true;
  }

  console.warn(`[Discord] Delivery ${id} for "${job.title}" ended as ${outcome.state}: ${outcome.reason}.`);
  return false;
}

async function processClaim(webhookUrl, claim, quickScore, profiles, minScore, cycleName) {
  let stillClaimed = claim.state === "claimed";
  try {
    if (!isLocationEligible(claim.job) || getCompensation(claim.job).status === "unpaid") {
      if (stillClaimed) stillClaimed = !await skipDelivery(claim);
      else await finishDelivery(claim._id, { state: "skipped" });
      return false;
    }
    if (!stillClaimed) {
      const payload = refreshDiscordFacts(claim.job, claim.payload, claim.firstSeenAt);
      return await sendDelivery(webhookUrl, { ...claim, payload });
    }

    const score = quickScore ?? await scoreJobForCandidates(claim.job, profiles);
    if (score.rejected || (score.maxScore || 0) < minScore) {
      stillClaimed = !await skipDelivery(claim);
      if (!stillClaimed) await markJobsAsSeen([claim.job]);
      return false;
    }

    const payload = buildDiscordPayload(claim.job, score, claim.firstSeenAt);
    const scoringMethod = quickScore ? "heuristic" : "standard";
    if (!await beginDelivery(claim, payload, scoringMethod)) return false;
    stillClaimed = false;
    return await sendDelivery(webhookUrl, { ...claim, payload, scoringMethod });
  } catch (error) {
    console.error(`[${cycleName}] Failed to process "${claim.job.title}": ${error.message}`);
    return false;
  } finally {
    if (stillClaimed) {
      await releaseClaim(claim).catch(error => {
        console.error(`[${cycleName}] Claim for "${claim.job.title}" will expire: ${error.message}`);
      });
    }
  }
}

export function createPipelineRun(cycleName = "Pipeline") {
  const webhookUrl = getWebhookUrl();
  const configuredLimit = parseInt(process.env.MAX_JOBS_PER_RUN || "40", 10);
  const runLimit = Number.isNaN(configuredLimit) ? 40 : Math.max(0, configuredLimit);
  const companyCounts = new Map();
  const threshold = parseInt(process.env.MIN_SCORE_THRESHOLD || "6", 10);
  const minScore = Number.isNaN(threshold) ? 6 : threshold;
  const profiles = webhookUrl ? loadProfiles() : [];
  const counts = { pushed: 0, skipped: 0 };
  const active = new Set();
  const attempted = new Set();
  const lanes = { quick: 0, standard: 0 };
  const laneLimit = 5;
  const quickScores = new Map();
  let claimedCount = 0;
  let dispatchQueued = false;
  let dispatchFinished = Promise.resolve();
  let dispatchError;

  function requestDispatch() {
    if (!webhookUrl || dispatchQueued || dispatchError || claimedCount >= runLimit) return;
    dispatchQueued = true;
    dispatchFinished = dispatchFinished.then(async () => {
      dispatchQueued = false;
      if (!dispatchError) await dispatch();
    }).catch(error => {
      dispatchError = error;
    });
  }

  async function dispatch() {
    if (claimedCount >= runLimit || (lanes.quick >= laneLimit && lanes.standard >= laneLimit)) return;
    const now = Date.now();
    const ready = (await listReadyDeliveries()).map(delivery => ({
      ...delivery,
      ...computePriorityScore(delivery.job, now)
    }));
    ready.sort((a, b) => {
      // Keep backlog order within each lane so fresh arrivals cannot starve older work.
      const queueOrder = (a.queuedAt ?? a.nextAttemptAt) - (b.queuedAt ?? b.nextAttemptAt);
      return queueOrder || b.priority - a.priority || b.timeMs - a.timeMs;
    });

    for (const candidate of ready) {
      if (claimedCount >= runLimit || (lanes.quick >= laneLimit && lanes.standard >= laneLimit)) break;
      if (attempted.has(candidate._id)) continue;
      const company = (candidate.job.company || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const companyCount = companyCounts.get(company) || 0;
      if (company.length > 2 && companyCount >= 2) continue;

      if (candidate.state !== "retry" && !quickScores.has(candidate._id)) {
        quickScores.set(candidate._id, scoreClearMatch(candidate.job, profiles, minScore));
      }
      const quickScore = quickScores.get(candidate._id);
      const lane = candidate.state === "retry" || quickScore ? "quick" : "standard";
      if (lanes[lane] >= laneLimit) continue;

      const claim = await claimDelivery(candidate);
      if (!claim) continue;
      attempted.add(candidate._id);
      companyCounts.set(company, companyCount + 1);
      claimedCount++;
      lanes[lane]++;
      // Clear matches and retries have their own slots and can post while AI calls are pending.
      const task = processClaim(webhookUrl, claim, quickScore, profiles, minScore, cycleName).then(pushed => {
        counts[pushed ? "pushed" : "skipped"]++;
      }).finally(() => {
        active.delete(task);
        lanes[lane]--;
        requestDispatch();
      });
      active.add(task);
    }
  }

  return {
    async submit(jobs, discoveredAt = new Date()) {
      if (jobs?.length) await enqueueDeliveries(filterJobs(jobs), discoveredAt);
      requestDispatch();
    },
    async finish() {
      if (!webhookUrl) console.warn(`[${cycleName}] Set DISCORD_WEBHOOK_URL to enable delivery.`);
      requestDispatch();
      for (;;) {
        const pendingDispatch = dispatchFinished;
        await pendingDispatch;
        if (active.size) await Promise.race(active);
        else if (pendingDispatch === dispatchFinished) break;
      }
      if (dispatchError) throw dispatchError;
      if (claimedCount) console.log(`[${cycleName}] ${counts.pushed} posted | ${counts.skipped} skipped or awaiting retry.`);
      return counts;
    }
  };
}

export async function runPipeline(rawJobs = [], cycleName = "Pipeline") {
  const run = createPipelineRun(cycleName);
  await run.submit(rawJobs);
  return run.finish();
}
