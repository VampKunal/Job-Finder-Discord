import crypto from "crypto";
import { fetchWithTimeout } from "../tools/fetch.js";
import { applyListingMetadata } from "../job_facts.js";

const FRESHERSWORLD_URLS = [
  { url: "https://r.jina.ai/https://www.freshersworld.com/jobs/category/it-software-jobs", location: "India" },
  { url: "https://r.jina.ai/https://www.freshersworld.com/jobs/job-in-delhi", location: "Delhi, India" },
  { url: "https://r.jina.ai/https://www.freshersworld.com/jobs/job-in-noida", location: "Noida, India" },
  { url: "https://r.jina.ai/https://www.freshersworld.com/jobs/job-in-gurgaon", location: "Gurgaon, India" }
];

export async function fetchFreshersworldJobs() {
  const jobs = [];
  const seen = new Set();
  const failures = [];

  for (const item of FRESHERSWORLD_URLS) {
    try {
      const res = await fetchWithTimeout(item.url, {
        headers: { "User-Agent": "Mozilla/5.0 JobBot/1.0", "X-Return-Format": "markdown" }
      }, 12000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const lines = text.split("\n");
      let cur = null;

      for (const line of lines) {
        const t = line.trim();
        if ((t.startsWith("### ") || t.startsWith("## ")) && t.length > 10) {
          if (cur && cur.title && cur.link && cur.description.length > 30) jobs.push(cur);
          
          const linkMatch = t.match(/\[(.*?)\]\((https?:\/\/[^\s)]+)\)/);
          const title = linkMatch
            ? linkMatch[1].replace(/\[|\]|\*\*/g, "").trim()
            : t.replace(/^[#*]+\s*/, "").replace(/\[|\]|\*\*/g, "").trim();

          if (title.length < 5) continue;

          const directLink = linkMatch ? linkMatch[2].trim() : null;
          if (!directLink || !directLink.includes("/jobs/")) {
            cur = null;
            continue;
          }

          const key = directLink;
          if (seen.has(key)) continue;
          seen.add(key);

          const hash = crypto.createHash("md5").update(key).digest("hex").substring(0, 12);
          cur = { 
            id: `freshersworld-${hash}`, 
            title: title.substring(0, 150), 
            company: "Freshersworld Listing", 
            link: directLink, 
            location: null,
            description: "", 
            postedAt: null,
            source: `Freshersworld (${item.location})` 
          };
        } else if (cur && !applyListingMetadata(cur, t) && t.length > 15) {
          cur.description += ` ${t}`;
        }
      }
      if (cur && cur.title && cur.link && cur.description.length > 30) jobs.push(cur);
    } catch (e) {
      failures.push(`${item.location}: ${e.message}`);
    }
  }

  const results = jobs.slice(0, 60);
  if (failures.length) throw Object.assign(new Error(failures.join("; ")), { partialJobs: results });
  return results;
}
