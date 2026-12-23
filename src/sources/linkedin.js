import * as cheerio from "cheerio";
import { pageBudget, pollPages } from "./pagination.js";
import { normalizeSourceDate } from "../job_facts.js";

const SEARCH_QUERIES = [
  // ── Priority 1: Delhi-NCR (Noida / Delhi / Gurgaon) Core & Strong Fit ──
  { keywords: "full stack developer fresher OR intern", location: "Delhi NCR" },
  { keywords: "software engineer OR SDE intern OR SDE-1", location: "Noida" },
  { keywords: "software engineer OR SDE intern OR SDE-1", location: "Gurgaon" },
  { keywords: "software engineer OR SDE intern OR SDE-1", location: "Delhi" },
  { keywords: "backend developer node OR typescript OR python", location: "Noida" },
  { keywords: "backend developer node OR typescript OR python", location: "Delhi NCR" },
  { keywords: "frontend developer react OR next.js", location: "Delhi NCR" },
  { keywords: "generative AI OR LLM OR AI agent OR RAG engineer", location: "Delhi NCR" },
  { keywords: "applied AI OR AI engineer OR forward deployed", location: "Delhi NCR" },
  { keywords: "solutions engineer OR integration engineer", location: "Delhi NCR" },
  { keywords: "platform engineer OR cloud engineer OR devops", location: "Delhi NCR" },
  { keywords: "graduate engineer trainee software", location: "Delhi NCR" },

  // ── Priority 2: Remote India (f_WT=2 = Remote) ─────────────────────────
  { keywords: "full stack developer intern OR fresher", location: "India", remote: true },
  { keywords: "software engineer intern OR SDE-1", location: "India", remote: true },
  { keywords: "backend developer node OR typescript OR fastapi", location: "India", remote: true },
  { keywords: "generative AI OR LLM OR AI agent OR RAG", location: "India", remote: true },
  { keywords: "forward deployed engineer OR applied AI", location: "India", remote: true },
  { keywords: "frontend developer react OR next.js", location: "India", remote: true },
  { keywords: "solutions engineer OR integration engineer", location: "India", remote: true },
  { keywords: "cloud engineer OR serverless OR platform engineer", location: "India", remote: true },

  // ── Priority 3: Pan-India Freshers & New Tech Roles ─────────────────────
  { keywords: "forward deployed engineer", location: "India" },
  { keywords: "generative AI engineer OR LLM engineer", location: "India" },
  { keywords: "AI agent developer OR agentic AI", location: "India" },
  { keywords: "SDE intern OR software developer intern", location: "India" },
  { keywords: "graduate engineer trainee software", location: "India" }
];

const DAY_MS = 24 * 60 * 60 * 1000;

function getLookbackSeconds(checkpoint, startedAt) {
  const anchor = Date.parse(checkpoint?.coveredAt ?? checkpoint?.coverageStartedAt ?? "");
  const gap = Number.isFinite(anchor) ? Math.max(0, startedAt.getTime() - anchor) : 0;
  return Math.min(14 * DAY_MS / 1000, Math.ceil((DAY_MS + gap) / 3600_000) * 3600);
}

async function fetchLinkedInPage(query, start, lookbackSeconds, signal) {
  const url = new URL("https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search");
  url.search = new URLSearchParams({
    keywords: query.keywords, location: query.location, sortBy: "DD",
    f_TPR: "r" + lookbackSeconds, start: String(start)
  });
  if (query.remote) url.searchParams.set("f_WT", "2");
  const deadline = AbortSignal.timeout(5000);
  const response = await fetch(url, {
    headers: { "Accept-Language": "en-US,en;q=0.9" },
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline
  });
  if (!response.ok) throw new Error("LinkedIn HTTP " + response.status);
  const html = await response.text();
  const $ = cheerio.load(html);
  const cards = $("li").filter((_, node) => $(node).find("a.base-card__full-link").length > 0);
  if (!cards.length) {
    if (!html.replace(/<!--[\s\S]*?-->/g, "").trim() || $(".jobs-search-no-results-banner, .no-results, .no-results__title").length) {
      return { jobs: [], ids: [], nextCursor: null };
    }
    throw new Error("LinkedIn returned an unexpected job search page");
  }

  const ids = [];
  const jobs = [];
  const seen = new Set();
  for (const node of cards) {
    const card = $(node);
    const title = card.find(".base-search-card__title").text().trim();
    const company = card.find(".base-search-card__subtitle").text().trim();
    const location = card.find(".job-search-card__location").text().trim();
    const href = card.find("a.base-card__full-link").attr("href");
    const link = href && URL.parse(href, url.origin);
    if (!link || link.protocol !== "https:" || !/(^|\.)linkedin\.com$/.test(link.hostname)) continue;
    const id = link.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/)?.[1];
    if (!id) continue;
    const key = "linkedin-" + id;
    ids.push(key);
    if (!title || seen.has(key)) continue;
    seen.add(key);
    const postedAt = normalizeSourceDate(card.find("time").attr("datetime"));
    jobs.push({ id: key, title, company: company || "LinkedIn Employer", link: link.origin + link.pathname,
      location: location || null, workplaceType: query.remote ? "remote" : undefined,
      description: title + " at " + (company || "Company") + ". Found via LinkedIn Public Jobs Search.",
      postedAt, source: query.remote ? "LinkedIn Remote" : "LinkedIn Public" });
  }
  if (!ids.length || !jobs.length) throw new Error("LinkedIn returned unrecognized job cards");
  return { jobs, ids, nextCursor: start + cards.length };
}

export const linkedInSources = SEARCH_QUERIES.map(query => ({
  id: "linkedin:" + JSON.stringify([query.keywords, query.location, Boolean(query.remote)]),
  name: "LinkedIn " + query.location + (query.remote ? " remote" : "") + " · " + query.keywords,
  provider: "LinkedIn",
  paginated: true,
  timeoutMs: 75_000,
  fn: ({ checkpoint, startedAt, emit, signal }) => pollPages({
    firstCursor: 0, checkpoint, startedAt, emit, signal, maxPages: pageBudget("LINKEDIN_MAX_PAGES", 4),
    fetchPage: start => fetchLinkedInPage(query, start, getLookbackSeconds(checkpoint, startedAt), signal)
  })
}));

export async function fetchLinkedInJobs() {
  const jobs = new Map();
  for (let index = 0; index < linkedInSources.length; index += 8) {
    await Promise.allSettled(linkedInSources.slice(index, index + 8).map(source => source.fn({
      startedAt: new Date(), emit: rows => { for (const row of rows) if (!jobs.has(row.id)) jobs.set(row.id, row); }
    })));
  }
  return [...jobs.values()];
}
