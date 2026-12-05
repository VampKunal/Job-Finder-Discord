/**
 * Shared Processing Pipeline for Job Discovery Bot v2
 * Standardizes: Filtering -> Deduplication -> Freshness Prioritization -> LLM Scoring -> Discord Notification
 */

import { filterJobs, isDelhiNCRLocation, isRemotePaidJob } from "./filter.js";
import { filterUnseenJobs, markJobsAsSeen } from "./dedup.js";
import { scoreJobForCandidates } from "./score.js";
import { pushToDiscord } from "./discord.js";

function computePriorityScore(job, now) {
  const timeMs = job.date ? new Date(job.date).getTime() : 0;
  const ageHours = timeMs > 0 && !isNaN(timeMs) ? Math.max(0, (now - timeMs) / (1000 * 60 * 60)) : 72;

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

export async function runPipeline(rawJobs, cycleName = "Pipeline") {
  if (!rawJobs || rawJobs.length === 0) {
    console.log(`[${cycleName}] No raw jobs provided.`);
    return { pushed: 0, skipped: 0 };
  }

  // 1. India-First & Role-Fit Filtering
  const filteredJobs = filterJobs(rawJobs);
  console.log(`[${cycleName}] Filtered ${rawJobs.length} raw jobs -> ${filteredJobs.length} eligible jobs.`);

  if (filteredJobs.length === 0) {
    return { pushed: 0, skipped: 0 };
  }

  // 2. Check unseen jobs WITHOUT marking unscored overflow as seen
  const newJobs = await filterUnseenJobs(filteredJobs);
  console.log(`[${cycleName}] Dedup check: ${newJobs.length} unseen new jobs.`);

  if (newJobs.length === 0) {
    return { pushed: 0, skipped: 0 };
  }

  // 3. Priority + Freshness Sort (LinkedIn + Delhi-NCR + Remote + Newest first)
  const now = Date.now();
  newJobs.sort((a, b) => {
    const pA = computePriorityScore(a, now);
    const pB = computePriorityScore(b, now);
    if (pB.priority !== pA.priority) return pB.priority - pA.priority;
    return pB.timeMs - pA.timeMs;
  });

  const under1Hour = newJobs.filter(j => j.date && (now - new Date(j.date).getTime()) <= 60 * 60 * 1000).length;
  const under24Hours = newJobs.filter(j => j.date && (now - new Date(j.date).getTime()) <= 24 * 60 * 60 * 1000).length;
  console.log(`[${cycleName}] 🕒 Freshness breakdown: ${under1Hour} posted <1h ago | ${under24Hours} posted <24h ago.`);

  // Cap jobs per cycle to respect API rate limits, processing the highest-priority freshest first
  const MAX_JOBS_PER_RUN = parseInt(process.env.MAX_JOBS_PER_RUN || "40", 10);
  const jobsToScore = newJobs.slice(0, MAX_JOBS_PER_RUN);
  if (newJobs.length > MAX_JOBS_PER_RUN) {
    console.log(`[${cycleName}] Processing top ${MAX_JOBS_PER_RUN} priority/fresh jobs out of ${newJobs.length} unseen jobs (remaining queued for next cycle).`);
  }

  // 4. LLM Scoring & Discord Notification Push
  let pushedCount = 0;
  let skippedCount = 0;
  const processedJobs = [];
  const batchSize = 5;

  for (let i = 0; i < jobsToScore.length; i += batchSize) {
    const chunk = jobsToScore.slice(i, i + batchSize);
    await Promise.all(
      chunk.map(async (job) => {
        try {
          const scoreObj = await scoreJobForCandidates(job);
          const pushed = await pushToDiscord(job, scoreObj);
          if (pushed) pushedCount++;
          else skippedCount++;
          processedJobs.push(job);
        } catch (err) {
          console.error(`[Scoring Error] Failed for job "${job.title}": ${err.message}`);
          skippedCount++;
          processedJobs.push(job);
        }
      })
    );
    if (i + batchSize < jobsToScore.length) {
      await new Promise(r => setTimeout(r, 200));
    }
  }

  // Mark only processed jobs as seen so queued jobs are not lost
  await markJobsAsSeen(processedJobs);

  console.log(`[${cycleName}] Finished: ${pushedCount} pushed to Discord | ${skippedCount} skipped.`);
  return { pushed: pushedCount, skipped: skippedCount };
}
