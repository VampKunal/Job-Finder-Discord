import { normalizeSourceDate } from "../job_facts.js";

/**
 * Naukri.com RSS Fetcher (Optimized)
 * Uses Naukri's public RSS feeds with strict 7s timeout & parallel fetching
 */

import Parser from "rss-parser";
import crypto from "crypto";

const parser = new Parser({
  timeout: 7000,
  customFields: { item: ["company"] }
});

const NAUKRI_FEEDS = [
  { url: "https://www.naukri.com/rss?ql=software+engineer+fresher&l=india&experience=0&qf=", label: "SWE Fresher" },
  { url: "https://www.naukri.com/rss?ql=web+developer+fresher&l=india&experience=0&qf=", label: "Web Dev Fresher" },
  { url: "https://www.naukri.com/rss?ql=python+developer+fresher&l=india&experience=0&qf=", label: "Python Fresher" },
  { url: "https://www.naukri.com/rss?ql=react+developer+fresher&l=india&experience=0&qf=", label: "React Fresher" },
  { url: "https://www.naukri.com/rss?ql=full+stack+developer+fresher&l=india&experience=0&qf=", label: "Full Stack Fresher" },
  { url: "https://www.naukri.com/rss?ql=machine+learning+intern&l=india&experience=0&qf=", label: "ML Intern" },
  { url: "https://www.naukri.com/rss?ql=software+intern&l=india&experience=0&qf=", label: "SWE Intern" },
  { url: "https://www.naukri.com/rss?ql=data+science+fresher&l=india&experience=0&qf=", label: "Data Science Fresher" },
  { url: "https://www.naukri.com/rss?ql=node+developer+fresher&l=india&experience=0&qf=", label: "Node Fresher" },
  { url: "https://www.naukri.com/rss?ql=java+developer+fresher&l=india&experience=0&qf=", label: "Java Fresher" },
  { url: "https://www.naukri.com/rss?ql=software+engineer+fresher&l=noida&experience=0&qf=", label: "Noida SWE Fresher", location: "Noida, India" },
  { url: "https://www.naukri.com/rss?ql=software+engineer+fresher&l=gurgaon&experience=0&qf=", label: "Gurgaon SWE Fresher", location: "Gurgaon, India" },
  { url: "https://www.naukri.com/rss?ql=software+engineer+fresher&l=delhi+ncr&experience=0&qf=", label: "Delhi NCR SWE Fresher", location: "Delhi NCR, India" },
  { url: "https://www.naukri.com/rss?ql=web+developer+fresher&l=noida&experience=0&qf=", label: "Noida Web Dev", location: "Noida, India" },
  { url: "https://www.naukri.com/rss?ql=react+developer+fresher&l=gurgaon&experience=0&qf=", label: "Gurgaon React Fresher", location: "Gurgaon, India" },
  { url: "https://www.naukri.com/rss?ql=full+stack+developer+fresher&l=delhi&experience=0&qf=", label: "Delhi Full Stack", location: "Delhi, India" },
  { url: "https://www.naukri.com/rss?ql=software+intern&l=noida&experience=0&qf=", label: "Noida SWE Intern", location: "Noida, India" },
  { url: "https://www.naukri.com/rss?ql=software+intern&l=gurgaon&experience=0&qf=", label: "Gurgaon SWE Intern", location: "Gurgaon, India" }
];

async function fetchFeed(feed, seen) {
  const jobs = [];
  try {
    const result = await parser.parseURL(feed.url);
    const items = result.items || [];

    for (const item of items) {
      const title = (item.title || "").trim();
      const link = (item.link || "").trim();
      if (!title || !link) continue;

      const stableKey = `naukri_${title}_${link}`.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (seen.has(stableKey)) continue;
      seen.add(stableKey);

      const hash = crypto.createHash("md5").update(stableKey).digest("hex").substring(0, 12);
      const description = (item.contentSnippet || item.content || "").replace(/<[^>]*>?/gm, "");

      jobs.push({
        id: `naukri-${hash}`,
        title,
        company: item.company || item.creator || "Naukri Employer",
        link,
        location: item.location || null,
        description: description.length > 50 ? description : `${title}. Found via Naukri RSS (${feed.label}).`,
        postedAt: normalizeSourceDate(item.pubDate),
        source: `Naukri (${feed.label})`
      });
    }
  } catch (e) {
    // Silently handle timeouts or errors
  }
  return jobs;
}

export async function fetchNaukriJobs() {
  const seen = new Set();
  const results = await Promise.allSettled(NAUKRI_FEEDS.map(f => fetchFeed(f, seen)));
  const jobs = [];

  for (const res of results) {
    if (res.status === "fulfilled" && Array.isArray(res.value)) {
      jobs.push(...res.value);
    }
  }

  return jobs;
}
