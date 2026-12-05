/**
 * Remote Tech Job APIs Fetcher (Remotive, Himalayas, Jobicy, RemoteOK)
 * Ultra-fast JSON feeds (~200-2000ms) for worldwide / India-eligible remote roles.
 */

import { fetchWithTimeout } from "../tools/fetch.js";

function stripHtml(html) {
  return (html || "").replace(/<[^>]*>?/gm, " ").replace(/\s+/g, " ").trim();
}

async function fetchRemotive() {
  try {
    const res = await fetchWithTimeout("https://remotive.com/api/remote-jobs?category=software-dev&limit=50", {}, 5000);
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data.jobs) ? data.jobs : [];
    return list.map(j => ({
      id: `remotive-${j.id}`,
      title: j.title,
      company: j.company_name || "Remotive Employer",
      link: j.url,
      location: j.candidate_required_location || "Remote (Worldwide)",
      salary: j.salary || undefined,
      description: stripHtml(j.description).slice(0, 3500),
      date: j.publication_date ? new Date(j.publication_date).toISOString() : new Date().toISOString(),
      source: "Remotive"
    }));
  } catch {
    return [];
  }
}

async function fetchHimalayas() {
  try {
    const res = await fetchWithTimeout("https://himalayas.app/jobs/api?limit=50", {}, 5000);
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data.jobs) ? data.jobs : [];
    return list.map(j => {
      const locs = Array.isArray(j.locationRestrictions) && j.locationRestrictions.length > 0
        ? j.locationRestrictions.join(", ")
        : "Remote (Worldwide)";
      return {
        id: `himalayas-${j.guid || j.slug || Math.random().toString(36).slice(2)}`,
        title: j.title,
        company: j.companyName || "Himalayas Employer",
        link: j.applicationLink || `https://himalayas.app/jobs/${j.slug}`,
        location: locs,
        salary: j.minSalary && j.maxSalary ? `${j.currency || "$"}${j.minSalary}-${j.maxSalary}` : undefined,
        description: stripHtml(j.description || j.excerpt).slice(0, 3500),
        date: j.pubDate ? new Date(j.pubDate * 1000).toISOString() : new Date().toISOString(),
        source: "Himalayas"
      };
    });
  } catch {
    return [];
  }
}

async function fetchJobicy() {
  try {
    const res = await fetchWithTimeout("https://jobicy.com/api/v2/remote-jobs?count=40&industry=dev", {}, 5000);
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data.jobs) ? data.jobs : [];
    return list.map(j => ({
      id: `jobicy-${j.id}`,
      title: j.jobTitle,
      company: j.companyName || "Jobicy Employer",
      link: j.url,
      location: j.jobGeo || "Remote (Worldwide)",
      salary: j.annualSalaryMin && j.annualSalaryMax ? `${j.salaryCurrency || "$"}${j.annualSalaryMin}-${j.annualSalaryMax}` : undefined,
      description: stripHtml(j.jobDescription || j.jobExcerpt).slice(0, 3500),
      date: j.pubDate ? new Date(j.pubDate).toISOString() : new Date().toISOString(),
      source: "Jobicy"
    }));
  } catch {
    return [];
  }
}

async function fetchRemoteOK() {
  try {
    const res = await fetchWithTimeout("https://remoteok.com/api", {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; JobBot/2.0)" }
    }, 6000);
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data) ? data.filter(x => x && x.id && x.position) : [];
    return list.slice(0, 50).map(j => ({
      id: `remoteok-${j.id}`,
      title: j.position,
      company: j.company || "RemoteOK Employer",
      link: j.apply_url || j.url,
      location: j.location || "Remote (Worldwide)",
      salary: j.salary_min && j.salary_max ? `$${j.salary_min}-$${j.salary_max}` : undefined,
      description: stripHtml(j.description).slice(0, 3500),
      date: j.date ? new Date(j.date).toISOString() : new Date().toISOString(),
      source: "RemoteOK"
    }));
  } catch {
    return [];
  }
}

export async function fetchRemoteAPIJobs() {
  const results = await Promise.allSettled([
    fetchRemotive(),
    fetchHimalayas(),
    fetchJobicy(),
    fetchRemoteOK()
  ]);

  const jobs = [];
  for (const res of results) {
    if (res.status === "fulfilled" && Array.isArray(res.value)) {
      jobs.push(...res.value);
    }
  }
  return jobs;
}
