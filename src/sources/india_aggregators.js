/**
 * Google Jobs / Free India Aggregator Direct Listings Fetcher
 * Only emits opportunities with verified individual job links (rejects search landing pages)
 */

import crypto from "crypto";
import { fetchWithTimeout } from "../tools/fetch.js";
import { applyListingMetadata } from "../job_facts.js";

const INDIA_JOB_PAGES = [
  { url: "https://r.jina.ai/https://www.foundit.in/srp/results?searchType=personalised&query=software+intern&locations=india&experienceRanges=0~1", source: "Foundit India", location: "India" },
  { url: "https://r.jina.ai/https://www.shine.com/job-search/software-engineer-fresher-jobs", source: "Shine", location: "India" },
  { url: "https://r.jina.ai/https://www.timesjobs.com/candidate/job-search.html?searchType=personalise&from=submit&searchTextSrc=&searchTextText=software+developer&txtKeywords=software+developer+fresher&txtLocation=india&cboWorkExp1=0", source: "TimesJobs", location: "India" },
  { url: "https://r.jina.ai/https://www.foundit.in/srp/results?searchType=personalised&query=software+intern&locations=noida,gurgaon,delhi&experienceRanges=0~1", source: "Foundit NCR", location: "Delhi NCR, India" },
  { url: "https://r.jina.ai/https://www.shine.com/job-search/software-engineer-fresher-jobs-in-delhi-ncr", source: "Shine NCR", location: "Delhi NCR, India" },
  { url: "https://r.jina.ai/https://www.timesjobs.com/candidate/job-search.html?searchType=personalise&from=submit&searchTextSrc=&searchTextText=software+developer&txtKeywords=software+developer+fresher&txtLocation=noida,gurgaon,delhi&cboWorkExp1=0", source: "TimesJobs NCR", location: "Delhi NCR, India" }
];

async function scrapeJinaPage(url, source) {
  const jobs = [];
  const seen = new Set();

  try {
    const res = await fetchWithTimeout(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) JobBot/1.0",
        "X-Return-Format": "markdown"
      }
    }, 12000);

    if (!res.ok) throw new Error("India aggregator HTTP " + res.status);

    const text = await res.text();
    const lines = text.split("\n");
    let currentJob = null;

    for (const line of lines) {
      const trimmed = line.trim();

      if ((trimmed.startsWith("### ") || trimmed.startsWith("## ") || trimmed.startsWith("**")) && trimmed.length > 10) {
        // Push previous job if it has a real individual application link
        if (currentJob && currentJob.title && currentJob.link && currentJob.description.length > 30) {
          jobs.push(currentJob);
        }
        currentJob = null;

        // Must find a markdown link to a specific job post
        const linkMatch = trimmed.match(/\[(.*?)\]\((https?:\/\/[^\s)]+)\)/);
        if (!linkMatch) continue;

        const directLink = linkMatch[2].trim();
        // Reject if the link is just another search results or landing page
        if (
          !directLink ||
          directLink.includes("/job-search") ||
          directLink.includes("/srp/") ||
          directLink.includes("/candidate/") ||
          directLink.includes("/results?") ||
          directLink.endsWith(".com") ||
          directLink.endsWith(".in") ||
          directLink.endsWith(".com/") ||
          directLink.endsWith(".in/")
        ) {
          continue;
        }

        const titleClean = linkMatch[1].replace(/^[#*]+\s*/, "").replace(/\*\*/g, "").replace(/\[|\]/g, "").trim();
        if (titleClean.length < 5) continue;

        const stableKey = directLink;
        if (seen.has(stableKey)) continue;
        seen.add(stableKey);

        const hash = crypto.createHash("md5").update(stableKey).digest("hex").substring(0, 12);

        currentJob = {
          id: `${source.toLowerCase().replace(/[^a-z0-9]/g, "")}-${hash}`,
          title: titleClean.substring(0, 150),
          company: `${source} Listing`,
          link: directLink,
          location: null,
          description: "",
          postedAt: null,
          source: source
        };
      } else if (currentJob && !applyListingMetadata(currentJob, trimmed) && trimmed.length > 15) {
        if (/^at\s|^company:\s|^employer:\s/i.test(trimmed)) {
          currentJob.company = trimmed.replace(/^(at|company:|employer:)\s*/i, "").trim();
        } else {
          currentJob.description += ` ${trimmed}`;
        }
      }
    }

    if (currentJob && currentJob.title && currentJob.link && currentJob.description.length > 30) {
      jobs.push(currentJob);
    }
  } catch (error) {
    throw error;
  }

  return jobs;
}

export const indiaAggregatorSources = INDIA_JOB_PAGES.map(page => ({
  name: page.source,
  fn: () => scrapeJinaPage(page.url, page.source)
}));

export async function fetchIndiaAggregatorJobs() {
  const results = await Promise.allSettled(indiaAggregatorSources.map(source => source.fn()));
  const allJobs = [];

  for (const result of results) {
    if (result.status === "fulfilled" && Array.isArray(result.value)) {
      allJobs.push(...result.value);
    }
  }

  return allJobs.slice(0, 40);
}
