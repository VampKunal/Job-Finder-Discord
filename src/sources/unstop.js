/**
 * Unstop Public JSON API Fetcher (India Jobs & Paid Internships)
 * Fetches fresh tech jobs and internships directly from Unstop's public search API.
 */

import { pageBudget, pollPages } from "./pagination.js";
import { normalizeSourceDate } from "../job_facts.js";

const UNSTOP_ENDPOINTS = [
  { type: "jobs", label: "Unstop Jobs" },
  { type: "internships", label: "Unstop Internships" }
];

async function fetchUnstopPage(endpoint, page, signal) {
  const url = new URL("https://unstop.com/api/public/opportunity/search-result");
  url.search = new URLSearchParams({ opportunity: endpoint.type, per_page: "30", page: String(page) });
  const deadline = AbortSignal.timeout(6000);
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      "Accept": "application/json"
    },
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline
  });
  if (!response.ok) throw new Error(`Unstop HTTP ${response.status}`);
  const json = await response.json();
  const pagination = json?.data;
  if (!Array.isArray(pagination?.data)) throw new Error("Unstop returned an invalid opportunities page");
  if (pagination.current_page != null && Number(pagination.current_page) !== page) throw new Error("Unstop returned the wrong page");
  const items = pagination.data;
  const jobs = [];
  const seen = new Set();

  for (const item of items) {
    if (!item?.id) continue;
    const dedupKey = `unstop-${item.id}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    if (typeof item.title !== "string" || !item.title.trim()) continue;

    const detail = item.jobDetail || {};
    // Strictly skip unpaid listings
    if (detail.paid_unpaid === "unpaid") continue;

    const locs = Array.isArray(detail.locations) && detail.locations.length > 0
      ? detail.locations
      : Array.isArray(item.locations) ? item.locations : [];

    const location = locs.map(place => typeof place === "string" ? place : place?.name || place?.city).filter(Boolean).join("; ") || null;
    const workplaceType = detail.type === "wfh" ? "remote" : detail.type;

    let stipendStr = "";
    if (detail.show_salary && (detail.min_salary || detail.max_salary)) {
      const minS = detail.min_salary || detail.max_salary;
      const maxS = detail.max_salary || detail.min_salary;
      const unit = detail.pay_in === "monthly" ? "/mo" : detail.pay_in === "annually" ? "/yr" : "";
      stipendStr = minS === maxS ? `₹${minS}${unit}` : `₹${minS} - ₹${maxS}${unit}`;
    }

    const skills = Array.isArray(item.required_skills)
      ? item.required_skills.map(s => s?.skill_name || s?.name || s).filter(Boolean).join(", ")
      : "";

    const rawDesc = (item.details || "").replace(/<[^>]*>?/gm, " ").replace(/\s+/g, " ").trim();
    const description = [
      rawDesc,
      skills ? `Skills: ${skills}` : "",
      stipendStr ? `Compensation: ${stipendStr}` : "",
      detail.timing ? `Type: ${detail.timing}` : ""
    ].filter(Boolean).join("\n").trim() || `${item.title} at ${item.organisation?.name || "Company"}`;

    const link = item.seo_url || (item.public_url ? `https://unstop.com/${item.public_url.replace(/^\/+/, "")}` : "");
    if (!link) continue;

    jobs.push({
      id: dedupKey,
      title: item.title.trim(),
      company: item.organisation?.name || "Unstop Employer",
      link,
      location,
      workplaceType,
      stipend: stipendStr || undefined,
      paid_unpaid: detail.paid_unpaid || undefined,
      description,
      postedAt: normalizeSourceDate(item.published_at) ?? normalizeSourceDate(item.posted_at),
      approvedAt: normalizeSourceDate(item.approved_date),
      updatedAt: normalizeSourceDate(item.updated_at),
      source: endpoint.label
    });
  }

  if (items.length && !seen.size) throw new Error("Unstop returned opportunities without posting IDs");
  const lastPage = Number(pagination.last_page);
  const finished = !items.length || (lastPage > 0 && page >= lastPage) ||
    (Object.hasOwn(pagination, "next_page_url") && pagination.next_page_url === null);
  return { jobs, ids: [...seen], nextCursor: finished ? null : page + 1 };
}

export const unstopSources = UNSTOP_ENDPOINTS.map(endpoint => ({
  id: `unstop:${endpoint.type}`,
  name: endpoint.label,
  provider: "Unstop",
  paginated: true,
  timeoutMs: 85_000,
  fn: ({ checkpoint, startedAt, emit, signal }) => pollPages({
    firstCursor: 1, checkpoint, startedAt, emit, signal, maxPages: pageBudget("UNSTOP_MAX_PAGES", 4),
    fetchPage: page => fetchUnstopPage(endpoint, page, signal)
  })
}));

export async function fetchUnstopJobs() {
  const jobs = new Map();
  await Promise.allSettled(unstopSources.map(source => source.fn({
    startedAt: new Date(), emit: rows => { for (const row of rows) if (!jobs.has(row.id)) jobs.set(row.id, row); }
  })));
  return [...jobs.values()];
}
