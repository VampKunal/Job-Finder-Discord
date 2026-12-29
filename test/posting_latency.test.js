import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const originalDirectory = process.cwd();
const directory = await mkdtemp(join(tmpdir(), "job-bot-latency-"));
process.chdir(directory);
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: join(directory, ".env"),
  MONGODB_URI: "",
  GROQ_API_KEY: "gsk_mock_key",
  GROQ_BASE_URL: "http://127.0.0.1:1",
  GEMINI_API_KEY: "",
  DISCORD_WEBHOOK_URL: "https://discord.invalid/mock",
  MIN_SCORE_THRESHOLD: "6",
  MAX_JOBS_PER_RUN: "40"
});

const profile = { name: "Kunal Rai", role: "Full-Stack Engineer", skills: ["JavaScript", "Python"] };
await writeFile(join(directory, "profile.json"), JSON.stringify(profile));

const realFetch = globalThis.fetch;
let respond = () => { throw new Error("Unexpected external request"); };
globalThis.fetch = (...args) => respond(...args);
const { default: Groq } = await import("groq-sdk");
const { runSourceCycle } = await import("../src/source_cycle.js");
const { createPipelineRun } = await import("../src/pipeline.js");
const { evaluateHeuristicScoring, scoreClearMatch, scoreJobForCandidates } = await import("../src/score.js");
const { getJobKeys } = await import("../src/job_identity.js");

after(async () => {
  globalThis.fetch = realFetch;
  process.chdir(originalDirectory);
  await rm(directory, { recursive: true });
});

function listing(id, extra = {}) {
  return {
    id,
    title: "Software Engineer Intern",
    company: `Fixture ${id}`,
    location: "Delhi, India",
    source: "Lever",
    link: `https://jobs.invalid/positions/${id}`,
    description: "Build and maintain software with JavaScript and Python. ".repeat(6),
    postedAt: new Date().toISOString(),
    ...extra
  };
}

test("clear jobs post while a source and all standard scoring slots are blocked", async (t) => {
  const aiInProgress = Promise.withResolvers();
  const releaseAI = Promise.withResolvers();
  const releaseSlowSource = Promise.withResolvers();
  const clearPosted = Promise.withResolvers();
  let aiCalls = 0;
  const sent = [];
  let deadline;

  t.mock.method(Groq.Chat.Completions.prototype, "create", async () => {
    if (++aiCalls === 5) aiInProgress.resolve();
    await releaseAI.promise;
    return { choices: [{ message: { content: JSON.stringify({
      bestMatch: "Kunal Rai",
      candidates: [{ name: "Kunal Rai", score: 9, remoteEligible: "Yes (India)" }]
    }) } }] };
  });
  respond = async (url, options) => {
    assert.equal(new URL(url).hostname, "discord.invalid");
    assert.equal(new URL(url).searchParams.get("wait"), "true");
    const [embed] = JSON.parse(options.body).embeds;
    sent.push(embed.url);
    if (embed.url.endsWith("/clear")) clearPosted.resolve();
    return Response.json({ id: `mock-${sent.length}` });
  };

  const ambiguous = Array.from({ length: 5 }, (_, i) => listing(`ambiguous-${i}`, { title: "Software Engineer" }));
  const clear = listing("clear");
  const run = runSourceCycle([
    { name: "Needs AI", fn: () => ambiguous },
    { name: "Clear role", fn: async () => { await aiInProgress.promise; return [clear]; } },
    { name: "Slow source", fn: () => releaseSlowSource.promise }
  ], "Mocked latency run");

  try {
    await Promise.race([clearPosted.promise, new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error("Clear job did not post while other work was blocked")), 3000);
    })]);
    assert.deepEqual(sent, [clear.link]);
    assert.equal(aiCalls, 5);
  } finally {
    clearTimeout(deadline);
    aiInProgress.resolve();
    releaseAI.resolve();
    releaseSlowSource.resolve([listing("slow-source")]);
    await run;
  }

  assert.deepEqual(await run, { pushed: 7, skipped: 0 });
  assert.equal(aiCalls, 5);
  assert.equal(new Set(sent).size, 7);
});

test("the clear-match path requires job details, relevant skills and entry-level requirements", () => {
  const job = listing("eligibility");
  assert.ok(scoreClearMatch(job, [profile], 6));
  assert.equal(scoreClearMatch({ ...job, title: "Software Engineer" }, [profile], 6), null);
  assert.equal(scoreClearMatch({ ...job, description: "Found via LinkedIn Public Jobs Search" }, [profile], 6), null);
  assert.equal(scoreClearMatch({ ...job, description: `${job.description} Minimum 3 years of experience.` }, [profile], 6), null);
  assert.equal(scoreClearMatch({ ...job, location: "Remote, India" }, [profile], 6), null);
  assert.equal(scoreClearMatch(job, [{ ...profile, skills: ["Java", "Python"] }], 6), null);
});

test("persists confirmed latency and honors a single run budget across submissions", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const clock = Date.now();
  const firstSeenAt = new Date(clock - 10_000);
  const first = listing("latency-first");
  const second = listing("latency-second");
  let sends = 0;
  respond = async url => {
    assert.equal(new URL(url).hostname, "discord.invalid");
    sends++;
    t.mock.timers.tick(1500);
    return Response.json({ id: `latency-${sends}` });
  };

  process.env.MAX_JOBS_PER_RUN = "1";
  try {
    const run = createPipelineRun("Latency budget");
    await run.submit([first], firstSeenAt);
    await run.submit([second], new Date(clock));
    assert.equal((await run.finish()).pushed, 1);
  } finally {
    process.env.MAX_JOBS_PER_RUN = "40";
  }

  const next = createPipelineRun("Backlog latency");
  assert.equal((await next.finish()).pushed, 1);
  assert.equal(sends, 2);

  const rows = JSON.parse(await readFile(join(directory, "data", "discord_deliveries.json"), "utf8"));
  const keys = getJobKeys(first);
  const row = rows.find(entry => entry.keys.some(key => keys.includes(key)));
  assert.equal(row.confirmedAt, new Date(clock + 1500).toISOString());
  assert.equal(row.firstSeenAt, firstSeenAt.toISOString());
  assert.equal(row.deliveryMs, 11_500);
  assert.ok(row.webhookMs >= 0);
  assert.equal(row.scoringMethod, "heuristic");
  assert.equal(row.source, first.source);
});

test("rate-limited models cool down across jobs and resume after Retry-After", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 29) });
  const models = ["openai/gpt-oss-20b", "openai/gpt-oss-120b", "qwen/qwen3.8-27b"];
  const calls = [];
  let recovered = false;
  t.mock.method(Groq.Chat.Completions.prototype, "create", async ({ model }) => {
    calls.push(model);
    if (!recovered) {
      throw Object.assign(new Error("Rate limited"), {
        status: 429,
        headers: { "retry-after": "864" }
      });
    }
    return { choices: [{ message: { content: JSON.stringify({
      bestMatch: profile.name,
      favoredReason: "AI evaluated the role",
      candidates: [{ name: profile.name, score: 9 }]
    }) } }] };
  });

  const job = listing("rate-limited", { title: "Software Engineer" });
  const offlineScore = evaluateHeuristicScoring(job, [profile]);
  assert.deepEqual(await scoreJobForCandidates(job, [profile]), offlineScore);
  assert.deepEqual(calls, models);

  t.mock.timers.tick(863_999);
  assert.deepEqual(await scoreJobForCandidates(job, [profile]), offlineScore);
  assert.deepEqual(calls, models);

  recovered = true;
  t.mock.timers.tick(1);
  const aiScore = await scoreJobForCandidates(job, [profile]);
  assert.equal(aiScore.favoredReason, "AI evaluated the role");
  assert.deepEqual(calls, [...models, models[0]]);
});
