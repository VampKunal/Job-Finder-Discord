/**
 * LinkedIn Public Guest Jobs API Fetcher v3 (Ultra-Fast Parallel)
 * 
 * Performance & Priority Optimizations:
 * - Reduced timeout to 5s per request via fetchWithTimeout
 * - Runs ALL search queries concurrently in parallel with Promise.allSettled
 * - Consolidates queries into top-yield tech & fresher roles for India
 * - Scrape completes in ~2 to 4 seconds total
 */

import * as cheerio from "cheerio";
import { fetchWithTimeout } from "../tools/fetch.js";

export async function fetchLinkedInJobs() {
  const searchQueries = [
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

  const jobs = [];
  const seen = new Set();

  async function processQuery(q) {
    try {
      const remoteParam = q.remote ? "&f_WT=2" : "";
      const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodeURIComponent(q.keywords)}&location=${encodeURIComponent(q.location)}${remoteParam}&sortBy=DD&f_TPR=r86400&start=0`;

      const res = await fetchWithTimeout(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9"
        }
      }, 5000);

      if (!res.ok) return [];

      const html = await res.text();
      const $ = cheerio.load(html);
      const queryJobs = [];

      $("li").each((_, el) => {
        const title = $(el).find(".base-search-card__title").text().trim();
        const company = $(el).find(".base-search-card__subtitle").text().trim();
        const locationText = $(el).find(".job-search-card__location").text().trim();
        const link = $(el).find("a.base-card__full-link").attr("href");
        const dateText = $(el).find("time").attr("datetime") || $(el).find("time").text().trim();

        if (title && link) {
          const cleanLink = link.split("?")[0];
          const jobId = cleanLink.split("-").pop() || Math.random().toString(36).substring(7);
          const dedupKey = `linkedin-${jobId}`;

          if (seen.has(dedupKey)) return;
          seen.add(dedupKey);

          const finalLoc = q.remote
            ? (locationText && !locationText.toLowerCase().includes("remote") ? `${locationText} (Remote)` : (locationText || "Remote, India"))
            : (locationText || q.location);

          queryJobs.push({
            id: dedupKey,
            title,
            company: company || "LinkedIn Employer",
            link: cleanLink,
            location: finalLoc,
            description: `${title} at ${company || "Company"}. Location: ${finalLoc}. Found via LinkedIn Public Jobs Search.`,
            date: dateText ? new Date(dateText).toISOString() : new Date().toISOString(),
            source: q.remote ? "LinkedIn Remote" : "LinkedIn Public"
          });
        }
      });

      return queryJobs;
    } catch (err) {
      return [];
    }
  }

  // Execute in 2 fast concurrent batches to avoid 429 throttling while keeping total time ~2-3s
  const batchSize = 13;
  for (let i = 0; i < searchQueries.length; i += batchSize) {
    const batch = searchQueries.slice(i, i + batchSize);
    const results = await Promise.allSettled(batch.map(q => processQuery(q)));
    results.forEach(res => {
      if (res.status === "fulfilled" && Array.isArray(res.value)) {
        jobs.push(...res.value);
      }
    });
  }

  return jobs;
}
