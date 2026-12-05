/**
 * Unstop Public JSON API Fetcher (India Jobs & Paid Internships)
 * Fetches fresh tech jobs and internships directly from Unstop's public search API.
 */

import { fetchWithTimeout } from "../tools/fetch.js";

const UNSTOP_ENDPOINTS = [
  { url: "https://unstop.com/api/public/opportunity/search-result?opportunity=jobs&per_page=30&page=1", label: "Unstop Jobs" },
  { url: "https://unstop.com/api/public/opportunity/search-result?opportunity=internships&per_page=30&page=1", label: "Unstop Internships" }
];

export async function fetchUnstopJobs() {
  const jobs = [];
  const seen = new Set();

  const results = await Promise.allSettled(
    UNSTOP_ENDPOINTS.map(async (ep) => {
      const res = await fetchWithTimeout(ep.url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
          "Accept": "application/json"
        }
      }, 6000);
      if (!res.ok) return [];
      const json = await res.json();
      const items = json?.data?.data || [];
      return { items, label: ep.label };
    })
  );

  for (const res of results) {
    if (res.status !== "fulfilled" || !res.value?.items) continue;
    const { items, label } = res.value;

    for (const item of items) {
      if (!item.id || !item.title) continue;
      const dedupKey = `unstop-${item.id}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const detail = item.jobDetail || {};
      // Strictly skip unpaid listings
      if (detail.paid_unpaid === "unpaid") continue;

      const locs = Array.isArray(detail.locations) && detail.locations.length > 0
        ? detail.locations
        : Array.isArray(item.locations) ? item.locations : [];

      let locationStr = locs.length > 0 ? locs.join(", ") : "India";
      if (detail.type === "wfh" || detail.type === "remote") {
        locationStr = locationStr === "India" ? "Remote, India" : `${locationStr} (Remote)`;
      }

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
      ].filter(Boolean).join("\n").trim() || `${item.title} at ${item.organisation?.name || "Company"} (${locationStr})`;

      const link = item.seo_url || (item.public_url ? `https://unstop.com/${item.public_url.replace(/^\/+/, "")}` : "");
      if (!link) continue;

      jobs.push({
        id: dedupKey,
        title: item.title.trim(),
        company: item.organisation?.name || "Unstop Employer",
        link,
        location: locationStr,
        stipend: stipendStr || undefined,
        paid_unpaid: detail.paid_unpaid || undefined,
        description,
        date: item.approved_date || item.updated_at ? new Date(item.approved_date || item.updated_at).toISOString() : new Date().toISOString(),
        source: label
      });
    }
  }

  return jobs;
}
