import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const originalDirectory = process.cwd();
const directory = await mkdtemp(join(tmpdir(), "job-bot-facts-"));
process.chdir(directory);
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: join(directory, ".env"),
  MONGODB_URI: "",
  GROQ_API_KEY: "",
  GEMINI_API_KEY: "",
  DISCORD_WEBHOOK_URL: "https://discord.invalid/mock",
  MIN_SCORE_THRESHOLD: "1",
  MAX_JOBS_PER_RUN: "40",
  MAX_JOB_AGE_DAYS: "14"
});

const { isLocationEligible, isDelhiNCRLocation, isFakeJob, isGhostListing, isRemotePaidJob } = await import("../src/filter.js");
const { getCompensation, getPostingTime, normalizeSourceDate } = await import("../src/job_facts.js");
const { refreshDiscordFacts, buildDiscordPayload } = await import("../src/discord.js");
const { fetchATSJobs } = await import("../src/sources/ats.js");
const { remoteAPISources } = await import("../src/sources/remote_apis.js");
const { unstopSources } = await import("../src/sources/unstop.js");
const { runPipeline } = await import("../src/pipeline.js");

after(async () => {
  process.chdir(originalDirectory);
  await rm(directory, { recursive: true });
});

const HOUR = 3_600_000;
const score = { maxScore: 8, bestMatch: "Candidate", favoredReason: "JavaScript experience", candidates: [] };
const label = (embed, field) => embed.fields.find(item => item.name.endsWith(field))?.value;

function job(id, extra = {}) {
  return {
    id, title: "Software Engineer Intern", company: `Fixture Studios ${id}`,
    link: `https://jobs.invalid/positions/${id}`, source: "Fixture Feed", location: "Delhi, India",
    description: "Build production software with JavaScript and Python. ".repeat(6),
    postedAt: null,
    ...extra
  };
}

test("usable source dates retain their precision; update, invalid and legacy scrape dates cannot look fresh", () => {
  const now = Date.now();
  const old = new Date(now - 15 * 24 * HOUR).toISOString();
  const precise = new Date(now - HOUR / 2).toISOString();
  const day = new Date(now - 24 * HOUR).toISOString().slice(0, 10);
  assert.equal(normalizeSourceDate("2026-02-30"), null);
  assert.equal(normalizeSourceDate("2026-01-01Tbogus"), null);
  assert.equal(normalizeSourceDate("2026-01-01 14:15:30"), "2026-01-01");
  assert.equal(normalizeSourceDate(String(Math.floor(now / 1000))), new Date(Math.floor(now / 1000) * 1000).toISOString());
  assert.equal(isGhostListing(job("stale", { postedAt: old })), true);
  assert.equal(isGhostListing(job("edited", { updatedAt: old })), false);
  assert.equal(getPostingTime(job("future", { postedAt: new Date(now + HOUR).toISOString() })), null);

  const [fresh] = buildDiscordPayload(job("exact", { postedAt: precise }), score).embeds;
  assert.match(fresh.title, /JUST POSTED/);
  assert.match(label(fresh, "Posted"), /^<t:\d+:R>$/);
  assert.equal(fresh.timestamp, precise);

  const [dated] = buildDiscordPayload(job("date-only", { postedAt: day }), score).embeds;
  assert.doesNotMatch(dated.title, /JUST POSTED|\[NEW\]/);
  assert.equal(label(dated, "Posted"), day);
  assert.equal(dated.timestamp, undefined);

  const [unknown] = buildDiscordPayload(job("legacy", { date: precise, updatedAt: precise }), score, new Date(now)).embeds;
  assert.equal(label(unknown, "Posted"), "Unknown");
  assert.match(label(unknown, "First seen"), /^<t:\d+:R>$/);
  assert.equal(unknown.timestamp, undefined);
});

test("pay disclosure and India eligibility use explicit evidence", () => {
  const base = job("rules");
  const remoteIndia = { ...base, location: "Remote, India" };
  assert.equal(getCompensation(remoteIndia).label, "Unknown");
  assert.equal(isRemotePaidJob(remoteIndia), false);
  assert.equal(isRemotePaidJob({ ...remoteIndia, salary: "Competitive" }), false);
  assert.equal(isRemotePaidJob({ ...remoteIndia, salary: "₹12,000 / month" }), true);
  assert.equal(getCompensation({ ...remoteIndia, isPaid: true }).label, "Paid · amount unknown");
  assert.equal(isFakeJob({ ...base, description: `${base.description}\nStipend: not provided` }), false);
  assert.equal(isFakeJob({ ...base, title: "Unpaid Software Engineer Internship" }), true);
  assert.equal(isFakeJob({ ...base, description: `${base.description}This internship has no pay.` }), true);
  assert.equal(isFakeJob({ ...base, description: `${base.description}There are no pay details yet.` }), false);

  for (const [name, extra, expected] of [
    ["global customers", { location: null, description: "We build software for a global customer base." }, false],
    ["remote-first company", { location: "Remote", description: "Join our global remote-first team in APAC." }, false],
    ["global operations label", { location: "Remote – Global Operations" }, false],
    ["explicit worldwide", { location: "Remote (Worldwide)" }, true],
    ["explicit worldwide statement", { location: null, description: "You can work remotely from anywhere in the world." }, true],
    ["worldwide with exclusion", { location: "Remote (Worldwide)", description: "Open worldwide except India." }, false],
    ["Indianapolis", { location: "Indianapolis, IN" }, false],
    ["Delhi in New York", { location: "Delhi, NY" }, false],
    ["explicit India location", { location: "Bengaluru, India" }, true],
    ["explicit applicant residency", { location: "Remote", description: "Applicants must be based in India." }, true],
    ["restricted country data", { location: "Worldwide", eligibleCountries: ["US", "CA"] }, false],
    ["source without location", { location: null, source: "Freshersworld India" }, false],
    ["timezone mismatch", { location: "Worldwide", workplaceType: "remote", timezoneRestrictions: [-5, -4] }, false]
  ]) {
    assert.equal(isLocationEligible({ ...base, ...extra }), expected, name);
  }
  assert.equal(isDelhiNCRLocation({ ...base, location: "Pune, India", description: "Our customer is located in Delhi." }), false);
});

test("ATS and Unstop keep update, creation and approval timestamps separate from publication", async (t) => {
  const created = new Date(Date.now() - HOUR).toISOString();
  await writeFile(join(directory, "companies.json"), JSON.stringify([{ name: "Fixture Studio", greenhouse: "mock", lever: "mock", ashby: "mock" }]));
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    switch (url.hostname) {
      case "boards-api.greenhouse.io": return Response.json({ jobs: [{ id: 101, updated_at: created }] });
      case "api.lever.co": return Response.json([{ id: "a", createdAt: created, postedAt: created, country: "IN", salaryRange: { min: 10000, max: 15000, currency: "INR", interval: "monthly" } }, { id: "b", createdAt: created }]);
      case "api.ashbyhq.com":
        assert.equal(url.searchParams.get("includeCompensation"), "true");
        return Response.json({ jobs: [{ id: "c", publishedAt: created, workplaceType: "Hybrid", compensation: { scrapeableCompensationSalarySummary: "$20K–$30K" } }] });
      case "unstop.com": return Response.json({ data: { current_page: 1, last_page: 1, data: [
        { id: 1001, title: "Software Engineer Intern", updated_at: created, approved_date: created, seo_url: "https://unstop.com/jobs/fixture-1" },
        { id: 1002, title: "Software Engineer Intern", published_at: created, locations: ["Delhi, India"], seo_url: "https://unstop.com/jobs/fixture-2" }
      ] } });
      default: throw new Error(`Unexpected fixture host ${url.hostname}`);
    }
  });
  const [greenhouse, leverPublished, leverCreated, ashby] = await fetchATSJobs();
  assert.equal(greenhouse.postedAt, null);
  assert.equal(greenhouse.updatedAt, created);
  assert.equal(leverPublished.postedAt, created);
  assert.equal(getCompensation(leverPublished).label, "10000–15000 INR / monthly");
  assert.equal(leverCreated.postedAt, null);
  assert.equal(leverCreated.createdAt, created);
  assert.equal(ashby.postedAt, created);
  assert.equal(ashby.workplaceType, "Hybrid");
  assert.equal(getCompensation(ashby).label, "$20K–$30K");

  const unstop = [];
  await unstopSources[0].fn({ startedAt: new Date(), emit: rows => unstop.push(...rows) });
  assert.equal(unstop[0].postedAt, null);
  assert.equal(unstop[0].approvedAt, created);
  assert.equal(unstop[0].updatedAt, created);
  assert.equal(unstop[0].location, null);
  assert.equal(unstop[1].postedAt, created);
});

test("the remote feed distinguishes worldwide eligibility from missing or incompatible restrictions", async (t) => {
  const source = remoteAPISources.find(item => item.name === "Himalayas");
  const data = [
    { guid: "worldwide", locationRestrictions: [], timezoneRestrictions: [] },
    { guid: "missing" },
    { guid: "timezone", locationRestrictions: [], timezoneRestrictions: [-5] },
    { guid: "india", locationRestrictions: ["India"], timezoneRestrictions: [5.5] }
  ];
  t.mock.method(globalThis, "fetch", async input => {
    assert.equal(new URL(input).hostname, "himalayas.app");
    return Response.json({ jobs: data.map(item => ({
      title: "Software Engineer Intern", companyName: "Fixture Labs", pubDate: Math.floor(Date.now() / 1000), ...item
    })) });
  });
  const jobs = await source.fn();
  assert.deepEqual(jobs.map(isLocationEligible), [true, false, false, true]);
  assert.ok(jobs.every(item => item.postedAt && getCompensation(item).status === "unknown"));
});

test("Discord receives eligible jobs only and refreshes age and pay after a deferred retry", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const posted = [];
  let rateLimited = false;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(new URL(url).hostname, "discord.invalid");
    assert.equal(new URL(url).searchParams.get("wait"), "true");
    const [embed] = JSON.parse(options.body).embeds;
    if (!rateLimited) {
      rateLimited = true;
      assert.match(embed.title, /JUST POSTED/);
      return Response.json({ retry_after: 4 * HOUR / 1000 }, { status: 429 });
    }
    posted.push(embed);
    return Response.json({ id: "mock-confirmation" });
  });

  const eligible = job("retry-facts", { location: "Remote, India", postedAt: new Date().toISOString() });
  const vague = job("vague", { location: "Remote", description: "Our global team builds software for international customers." });
  assert.equal((await runPipeline([eligible, vague])).pushed, 0);
  t.mock.timers.tick(4 * HOUR);
  assert.equal((await runPipeline([])).pushed, 1);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].url, eligible.link);
  assert.doesNotMatch(posted[0].title, /JUST POSTED|\[NEW\]|Remote Paid/);
  assert.equal(label(posted[0], "Pay"), "Unknown");

  const legacy = { ...posted[0], title: "[JUST POSTED] Incorrect", description: "A match [🏠💰 Remote Paid]", fields: [{ name: "📅 Posted", value: "Recent" }] };
  const [refreshed] = refreshDiscordFacts({ ...eligible, postedAt: null }, { embeds: [legacy] }).embeds;
  assert.equal(label(refreshed, "Posted"), "Unknown");
  assert.equal(refreshed.timestamp, undefined);
  assert.doesNotMatch(refreshed.description, /Remote Paid/);
});
