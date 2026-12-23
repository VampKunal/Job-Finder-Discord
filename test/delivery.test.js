import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";

const originalDirectory = process.cwd();
const directory = await mkdtemp(join(tmpdir(), "job-bot-delivery-"));
process.chdir(directory);
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: join(directory, ".env"),
  MONGODB_URI: "",
  GROQ_API_KEY: "",
  GEMINI_API_KEY: "",
  DISCORD_WEBHOOK_URL: "https://discord.invalid/mock?thread_id=test",
  MIN_SCORE_THRESHOLD: "1",
  MAX_JOBS_PER_RUN: "40"
});

const { runPipeline } = await import("../src/pipeline.js");
const { matchesKeywords } = await import("../src/filter.js");
const { fetchATSJobs } = await import("../src/sources/ats.js");
const { fetchHNHiringJobs } = await import("../src/sources/hn_hiring.js");

after(async () => {
  process.chdir(originalDirectory);
  await rm(directory, { recursive: true });
});

function listing(id, extra = {}) {
  return {
    id,
    title: "Software Engineer Intern",
    company: `Audit ${id}`,
    link: `https://jobs.invalid/posting/${id}`,
    source: "Lever",
    location: "Delhi, India",
    description: "Build and maintain software with JavaScript and Python. ".repeat(6),
    postedAt: new Date().toISOString(),
    ...extra
  };
}

function mockWebhook(t, respond) {
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.toString(), "https://discord.invalid/mock?thread_id=test&wait=true");
    assert.equal(options.method, "POST");
    const [embed] = JSON.parse(options.body).embeds;
    assert.ok(embed.url);
    return respond(++attempts, embed);
  });
  return () => attempts;
}

const success = () => Response.json({ id: "discord-test-message" });

test("posts a Greenhouse listing and still excludes GitHub sources and links", async (t) => {
  const attempts = mockWebhook(t, success);
  const job = listing("gh-example-123", { source: "Greenhouse (Example)" });
  assert.equal(matchesKeywords({ ...job, source: "GitHub Internships" }), false);
  assert.equal(matchesKeywords({ ...job, link: "https://github.com/example/jobs" }), false);
  assert.deepEqual(await runPipeline([job]), { pushed: 1, skipped: 0 });
  assert.equal(attempts(), 1);
});

test("retries a temporary 503 and deduplicates after confirmation", async (t) => {
  const attempts = mockWebhook(t, attempt => attempt === 1 ? new Response(null, { status: 503 }) : success());
  const job = listing("transient");
  assert.equal((await runPipeline([job])).pushed, 1);
  assert.equal((await runPipeline([job])).pushed, 0);
  assert.equal(attempts(), 2);
});

test("resumes a rate-limited delivery after Retry-After without seeing the job again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const attempts = mockWebhook(t, attempt => attempt === 1
    ? Response.json({ retry_after: 90 }, { status: 429 })
    : success());
  const job = listing("rate-limited");
  assert.equal((await runPipeline([job])).pushed, 0);
  t.mock.timers.tick(89_000);
  assert.equal((await runPipeline([])).pushed, 0);
  assert.equal(attempts(), 1);
  t.mock.timers.tick(1000);
  const results = await Promise.all([runPipeline([]), runPipeline([job])]);
  assert.equal(results.reduce((sum, result) => sum + result.pushed, 0), 1);
  assert.equal(attempts(), 2);
});

test("defers a job after exhausting retries, then delivers in a later poll", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const attempts = mockWebhook(t, attempt => attempt <= 3 ? new Response(null, { status: 503 }) : success());
  assert.equal((await runPipeline([listing("exhausted")])).pushed, 0);
  assert.equal(attempts(), 3);
  t.mock.timers.tick(30_000);
  assert.equal((await runPipeline([])).pushed, 1);
  assert.equal(attempts(), 4);
});

test("overlapping pipelines make one send for different source IDs with the same URL", async (t) => {
  const attempts = mockWebhook(t, success);
  const job = listing("race");
  const other = listing("other-race", { link: job.link });
  const results = await Promise.all([runPipeline([job]), runPipeline([other])]);
  assert.equal(results.reduce((sum, result) => sum + result.pushed, 0), 1);
  assert.equal(attempts(), 1);
});

test("different openings with identical job details both post", async (t) => {
  const sent = [];
  mockWebhook(t, (_, embed) => {
    sent.push(embed.url);
    return success();
  });
  const first = listing("distinct-a", {
    company: "Birch Labs",
    link: "https://birch.jobs.invalid/jobs/OpenA?position=DeptA",
    applyUrl: "https://birch.jobs.invalid/jobs/apply"
  });
  const second = { ...first, id: "distinct-b", link: "https://birch.jobs.invalid/jobs/opena?position=DeptA" };
  const third = { ...first, id: "distinct-c", link: "https://birch.jobs.invalid/jobs/OpenA?position=depta" };
  assert.equal((await runPipeline([first, second, third])).pushed, 2);
  assert.equal((await runPipeline([])).pushed, 1);
  assert.deepEqual(new Set(sent), new Set([first.link, second.link, third.link]));
});

test("tracked copies and provider-specific posting and application links identify one job", async (t) => {
  const attempts = mockWebhook(t, success);
  const uuid = "f950f916-2356-4f2a-93f0-721032e26789";
  const first = listing(`ashby-maple-${uuid}`, {
    source: "Ashby (Maple)", link: `https://jobs.ashbyhq.com/maple/${uuid}`
  });
  const second = listing("remote-maple", {
    title: "Frontend Developer Intern", source: "RemoteOK", link: `https://jobs.ashbyhq.com/maple/${uuid}/application?utm_source=remoteok`
  });
  assert.equal((await runPipeline([first])).pushed, 1);
  assert.equal((await runPipeline([second])).pushed, 0);

  const tracked = listing("tracked-a", { link: "https://jobs.invalid/positions/TrackMe?team=Platform&jobId=31" });
  const copy = listing("tracked-b", { link: "https://jobs.invalid/positions/TrackMe?utm_source=mirror&jobId=31&team=Platform#apply" });
  assert.equal((await runPipeline([tracked, copy])).pushed, 1);
  assert.equal(attempts(), 2);
});

test("learns a source's employer link even after the original source has posted", async (t) => {
  const attempts = mockWebhook(t, success);
  const mirror = listing("mirror-first", { link: "https://jobs.invalid/mirror/one" });
  const employer = listing("employer", { link: "https://employer.invalid/jobs/req-123" });
  assert.equal((await runPipeline([mirror])).pushed, 1);
  assert.equal((await runPipeline([{ ...mirror, applyUrl: employer.link }])).pushed, 0);
  assert.equal((await runPipeline([employer])).pushed, 0);
  assert.equal(attempts(), 1);
});

test("a shared alias connects both copies in one poll regardless of feed order", async (t) => {
  const attempts = mockWebhook(t, success);
  const mirror = listing("bridge-first", { link: "https://jobs.invalid/mirror/two" });
  const employer = listing("bridge-last", { link: "https://employer.invalid/jobs/req-456" });
  assert.equal((await runPipeline([mirror, employer, { ...mirror, applyUrl: employer.link }])).pushed, 1);
  assert.equal(attempts(), 1);
});

test("a new alias merges two copies already waiting in the backlog", async (t) => {
  const attempts = mockWebhook(t, success);
  const mirror = listing("queue-copy-a", { link: "https://jobs.invalid/mirror/queued" });
  const employer = listing("queue-copy-b", { link: "https://employer.invalid/jobs/req-789" });
  process.env.MAX_JOBS_PER_RUN = "0";
  try {
    assert.equal((await runPipeline([mirror, employer])).pushed, 0);
  } finally {
    process.env.MAX_JOBS_PER_RUN = "40";
  }
  assert.equal((await runPipeline([{ ...mirror, applyUrl: employer.link }])).pushed, 1);
  assert.equal((await runPipeline([employer])).pushed, 0);
  assert.equal(attempts(), 1);
});

test("Ashby rows without IDs and HN comments with identical titles retain separate openings", async (t) => {
  const ashby = ["9bcd40e1-12b7-4bb8-852c-600877ba7639", "14a99e2d-36dc-45cc-ad7a-96b653da414b"].map(id => ({
    title: "Software Engineer Intern",
    location: "Delhi, India",
    jobUrl: `https://jobs.ashbyhq.com/acme/${id}`,
    applyUrl: `https://jobs.ashbyhq.com/acme/${id}/application`,
    descriptionPlain: "Build and maintain production software with JavaScript and Python. ".repeat(5)
  }));
  await writeFile(join(directory, "companies.json"), JSON.stringify([{ name: "Acme Labs", ashby: "acme" }]));
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const target = new URL(url);
    if (target.hostname === "api.ashbyhq.com") return Response.json({ jobs: ashby });
    if (target.hostname === "hn.algolia.com") {
      if (target.searchParams.get("tags").startsWith("story,")) return Response.json({ hits: [{ objectID: "900" }] });
      return Response.json({ hits: ["901", "902"].map(objectID => ({
        objectID, parent_id: 900,
        comment_text: `Maple Systems | Software Engineer Intern | Delhi, India\n${ashby[0].descriptionPlain}`
      })) });
    }
    assert.equal(target.hostname, "discord.invalid");
    sent.push(JSON.parse(options.body).embeds[0].url);
    return success();
  });
  const [atsJobs, hnJobs] = await Promise.all([fetchATSJobs(), fetchHNHiringJobs()]);
  assert.equal(atsJobs.length, 2);
  assert.deepEqual(hnJobs.map(job => job.id), ["hn-901", "hn-902"]);
  assert.equal((await runPipeline([...atsJobs, ...hnJobs])).pushed, 4);
  assert.equal(new Set(sent).size, 4);
});

test("does not resend automatically when Discord may already have accepted the post", async (t) => {
  const attempts = mockWebhook(t, () => { throw new DOMException("Timed out", "TimeoutError"); });
  const job = listing("uncertain");
  assert.equal((await runPipeline([job])).pushed, 0);
  assert.equal((await runPipeline([job])).pushed, 0);
  assert.equal(attempts(), 1);
});

test("a definitive rejection is not recorded as a delivered job", async (t) => {
  const attempts = mockWebhook(t, attempt => attempt === 1 ? new Response(null, { status: 401 }) : success());
  const job = listing("rejected");
  assert.equal((await runPipeline([job])).pushed, 0);
  assert.equal((await runPipeline([job])).pushed, 1);
  assert.equal(attempts(), 2);
});

test("the default 40-job limit leaves the rest queued for an empty poll", async (t) => {
  const urls = new Set();
  const attempts = mockWebhook(t, (_, embed) => {
    urls.add(embed.url);
    return success();
  });
  const jobs = Array.from({ length: 42 }, (_, i) => listing(`overflow-${i}`));
  assert.equal((await runPipeline(jobs)).pushed, 40);
  assert.equal((await runPipeline([])).pushed, 2);
  assert.equal((await runPipeline(jobs)).pushed, 0);
  assert.equal(urls.size, jobs.length);
  assert.equal(attempts(), jobs.length);
});

test("company cap defers distinct jobs and already-posted listings consume no slots", async (t) => {
  const sent = [];
  mockWebhook(t, (_, embed) => {
    sent.push(embed.url);
    return success();
  });
  const company = "Cedar Software";
  const jobs = ["Frontend", "Backend", "Full Stack", "Python", "AI"].map((role, i) => listing(`company-${i}`, {
    title: `${role} Developer Intern`, company, postedAt: new Date(Date.now() - i * 60000).toISOString()
  }));
  const other = listing("another-company");
  assert.equal((await runPipeline([...jobs.slice(0, 4).reverse(), other])).pushed, 3);
  assert.deepEqual(new Set(sent), new Set([jobs[0].link, jobs[1].link, other.link]));
  assert.equal((await runPipeline(jobs)).pushed, 2);
  assert.deepEqual(sent.slice(3), [jobs[2].link, jobs[3].link]);
  assert.equal((await runPipeline([])).pushed, 1);
  assert.equal(sent.at(-1), jobs[4].link);
});

test("a new local process drains backlog saved by a capped one-shot run", async () => {
  const cwd = await mkdtemp(join(directory, "restart-"));
  const pipelineUrl = new URL("../src/pipeline.js", import.meta.url).href;
  const runWorker = async jobs => {
    const code = `
      const { runPipeline } = await import(${JSON.stringify(pipelineUrl)});
      const sent = [];
      globalThis.fetch = async (url, options) => {
        if (url.hostname !== "discord.invalid") throw new Error("Unexpected host");
        sent.push(JSON.parse(options.body).embeds[0].url);
        return Response.json({ id: "mock" });
      };
      await runPipeline(${JSON.stringify(jobs)});
      console.log("POSTED=" + JSON.stringify(sent));
    `;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], {
      cwd, env: { ...process.env, MAX_JOBS_PER_RUN: "1" }, windowsHide: true, timeout: 10_000
    });
    return JSON.parse(stdout.split("POSTED=").at(-1));
  };

  const first = listing("restart-first");
  const second = listing("restart-second", { postedAt: first.postedAt });
  assert.deepEqual(await runWorker([first, second]), [first.link]);
  assert.deepEqual(await runWorker([]), [second.link]);
  assert.deepEqual(await runWorker([]), []);
});
