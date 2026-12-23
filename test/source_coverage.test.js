import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const originalDirectory = process.cwd();
const directory = await mkdtemp(join(tmpdir(), "job-bot-source-coverage-"));
process.chdir(directory);
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: join(directory, ".env"),
  MONGODB_URI: "",
  GROQ_API_KEY: "",
  GEMINI_API_KEY: "",
  DISCORD_WEBHOOK_URL: "https://discord.invalid/mock",
  MIN_SCORE_THRESHOLD: "1",
  MAX_JOBS_PER_RUN: "40",
  LINKEDIN_MAX_PAGES: "3",
  UNSTOP_MAX_PAGES: "3"
});

const { runSourceCycle } = await import("../src/source_cycle.js");
const { linkedInSources } = await import("../src/sources/linkedin.js");
const { unstopSources } = await import("../src/sources/unstop.js");
const { getATSSources } = await import("../src/sources/ats.js");
const { getSourceStates } = await import("../src/source_state.js");
const DAY = 24 * 60 * 60 * 1000;

after(async () => {
  process.chdir(originalDirectory);
  await rm(directory, { recursive: true });
});

function mockNetwork(t, respond) {
  const posted = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "discord.invalid") {
      assert.equal(url.searchParams.get("wait"), "true");
      posted.push(JSON.parse(options.body).embeds[0].url);
      return Response.json({ id: `mock-${posted.length}` });
    }
    return respond(url);
  });
  return posted;
}

function linkedInCards(...ids) {
  // Deliberately include a relative display date. It must not discard the other cards.
  return new Response(ids.map(id => `<li>
    <a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/engineer-${id}?trk=fixture"></a>
    <h3 class="base-search-card__title">Software Engineer Intern</h3>
    <h4 class="base-search-card__subtitle">Example Studio ${id}</h4>
    <span class="job-search-card__location">Delhi, India</span>
    <time datetime="${id % 2 ? "2 hours ago" : new Date().toISOString()}"></time>
  </li>`).join(""));
}

test("LinkedIn widens its lookback after an outage and resumes after a page failure", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const source = linkedInSources[0];
  let mode = "seed";
  const calls = [];
  const posted = mockNetwork(t, url => {
    assert.equal(url.hostname, "www.linkedin.com");
    const start = Number(url.searchParams.get("start"));
    calls.push({ start, window: Number(url.searchParams.get("f_TPR").slice(1)) });
    if (mode === "seed") return start === 0 ? linkedInCards(100) : linkedInCards();
    if (mode === "error" && start > 0) return new Response(null, { status: 429 });
    const pages = { 0: [101, 102], 2: [103, 104], 4: [105, 106], 6: [107] };
    return linkedInCards(...(pages[start] || []));
  });

  assert.equal((await runSourceCycle([source], "LinkedIn seed")).pushed, 1);
  const seed = (await getSourceStates([source.id])).get(source.id);
  assert.equal(seed.status, "ok");
  assert.equal(seed.checkpoint.resumeCursor, null);

  t.mock.timers.tick(3 * DAY);
  mode = "catch-up";
  calls.length = 0;
  assert.equal((await runSourceCycle([source], "LinkedIn catch-up")).pushed, 6);
  assert.deepEqual(calls.map(call => call.start), [0, 2, 4]);
  assert.ok(calls.every(call => call.window >= 4 * DAY / 1000));
  const partial = (await getSourceStates([source.id])).get(source.id);
  assert.equal(partial.status, "catching_up");
  assert.equal(partial.checkpoint.resumeCursor, 4);
  assert.equal(partial.checkpoint.coveredAt, seed.checkpoint.coveredAt);

  t.mock.timers.tick(60_000);
  mode = "error";
  assert.equal((await runSourceCycle([source], "LinkedIn rate limit")).pushed, 0);
  const failed = (await getSourceStates([source.id])).get(source.id);
  assert.equal(failed.status, "failed");
  assert.match(failed.lastError, /429/);
  assert.equal(new Date(failed.lastSuccessAt).getTime(), new Date(partial.lastSuccessAt).getTime());
  assert.deepEqual(failed.checkpoint, partial.checkpoint);

  t.mock.timers.tick(60_000);
  mode = "catch-up";
  calls.length = 0;
  assert.equal((await runSourceCycle([source], "LinkedIn resume")).pushed, 1);
  assert.deepEqual(calls.map(call => call.start), [0, 4, 6]);
  t.mock.timers.tick(60_000);
  assert.equal((await runSourceCycle([source], "LinkedIn catch-up complete")).pushed, 0);
  assert.equal((await getSourceStates([source.id])).get(source.id).checkpoint.resumeCursor, null);
  assert.equal(new Set(posted).size, 8);
  assert.equal(posted.length, 8);
});

function unstopPage(page, lastPage, ids) {
  return Response.json({ data: { current_page: page, last_page: lastPage, data: ids.map(id => ({
    id,
    title: "Software Engineer Intern",
    organisation: { name: `Acme Studio ${id}` },
    seo_url: `https://unstop.com/jobs/software-engineer-${id}`,
    details: "Build and maintain software using JavaScript and Python. ".repeat(6),
    locations: ["Delhi, India"]
  })) } });
}

test("Unstop keeps separate feed checkpoints and resumes beyond the page limit", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const [jobs, internships] = unstopSources;
  const pages = [];
  const posted = mockNetwork(t, url => {
    assert.equal(url.hostname, "unstop.com");
    assert.equal(url.searchParams.get("per_page"), "30");
    const page = Number(url.searchParams.get("page"));
    if (url.searchParams.get("opportunity") === "internships") return unstopPage(page, 1, []);
    pages.push(page);
    return unstopPage(page, 5, [page * 1000]);
  });

  assert.equal((await runSourceCycle([jobs, internships], "Unstop seed")).pushed, 3);
  assert.deepEqual(pages, [1, 2, 3]);
  const saved = JSON.parse(await readFile(join(directory, "data", "source_status.json"), "utf8"));
  assert.equal(saved.find(row => row._id === jobs.id).checkpoint.resumeCursor, 3);
  assert.equal(saved.find(row => row._id === internships.id).status, "ok");
  assert.equal(saved.find(row => row._id === internships.id).lastJobCount, 0);

  pages.length = 0;
  t.mock.timers.tick(60_000);
  assert.equal((await runSourceCycle([jobs], "Unstop resume")).pushed, 1);
  assert.deepEqual(pages, [1, 3, 4]);
  pages.length = 0;
  t.mock.timers.tick(60_000);
  assert.equal((await runSourceCycle([jobs], "Unstop catch-up complete")).pushed, 1);
  assert.deepEqual(pages, [1, 4, 5]);
  assert.equal((await getSourceStates([jobs.id])).get(jobs.id).checkpoint.resumeCursor, null);
  assert.equal(posted.length, 5);
  assert.equal(new Set(posted).size, 5);
});

test("a page survives a later fetch error and a healthy empty board clears a failure", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  await writeFile(join(directory, "companies.json"), JSON.stringify([{ name: "Fixture", greenhouse: "fixture" }]));
  const [board] = getATSSources();
  const linkedin = linkedInSources[1];
  let recovered = false;
  const posted = mockNetwork(t, url => {
    if (url.hostname === "boards-api.greenhouse.io") {
      return recovered ? Response.json({ jobs: [] }) : new Response(null, { status: 503 });
    }
    assert.equal(url.hostname, "www.linkedin.com");
    if (url.searchParams.get("start") === "0") return linkedInCards(201);
    return recovered ? linkedInCards() : new Response(null, { status: 503 });
  });

  assert.equal((await runSourceCycle([board, linkedin], "Source failure test")).pushed, 1);
  const failed = await getSourceStates([board.name, linkedin.id]);
  assert.equal(failed.get(board.name).status, "failed");
  assert.equal(failed.get(linkedin.id).consecutiveFailures, 1);
  assert.equal(failed.get(linkedin.id).lastSuccessAt, undefined);
  t.mock.timers.tick(60_000);
  recovered = true;
  assert.equal((await runSourceCycle([board, linkedin], "Source recovery test")).pushed, 0);
  assert.equal(posted.length, 1);
  const recoveredState = await getSourceStates([board.name, linkedin.id]);
  assert.equal(recoveredState.get(board.name).status, "ok");
  assert.equal(recoveredState.get(board.name).lastJobCount, 0);
  assert.equal(recoveredState.get(linkedin.id).consecutiveFailures, 0);
  assert.ok(recoveredState.get(linkedin.id).lastSuccessAt);
});

test("unexpected HTML and invalid pagination responses are failures rather than empty successes", async t => {
  const linkedin = linkedInSources[2];
  const internships = unstopSources[1];
  const posted = mockNetwork(t, url => {
    if (url.hostname === "www.linkedin.com") return new Response("<html><body>Unexpected sign-in screen</body></html>");
    assert.equal(url.hostname, "unstop.com");
    return unstopPage(2, 3, [45]);
  });

  assert.deepEqual(await runSourceCycle([linkedin, internships], "Unexpected responses"), { pushed: 0, skipped: 0 });
  assert.equal(posted.length, 0);
  const states = await getSourceStates([linkedin.id, internships.id]);
  assert.match(states.get(linkedin.id).lastError, /unexpected job search page/);
  assert.match(states.get(internships.id).lastError, /wrong page/);
  assert.equal(states.get(linkedin.id).status, "failed");
  assert.equal(states.get(internships.id).status, "failed");
});
