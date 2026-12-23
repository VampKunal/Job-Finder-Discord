/**
 * Remote Tech Job APIs Fetcher (Remotive, Himalayas, Jobicy, RemoteOK)
 * Ultra-fast JSON feeds (~200-2000ms) for worldwide / India-eligible remote roles.
 */

import { fetchWithTimeout } from "../tools/fetch.js";
import { formatPayRange, normalizeSourceDate } from "../job_facts.js";

function stripHtml(html) {
  return (html || "").replace(/<[^>]*>?/gm, " ").replace(/\s+/g, " ").trim();
}

async function fetchRemotive() {
  const res = await fetchWithTimeout("https://remotive.com/api/remote-jobs?category=software-dev&limit=50", {}, 5000);
  if (!res.ok) throw new Error("Remote jobs feed HTTP " + res.status);
  const data = await res.json();
  if (!Array.isArray(data?.jobs)) throw new Error("Remote jobs feed returned an invalid jobs list");
  const list = data.jobs;
  return list.map(j => ({
    id: `remotive-${j.id}`,
    title: j.title,
    company: j.company_name || "Remotive Employer",
    link: j.url,
    location: j.candidate_required_location || null,
    workplaceType: "remote",
    salary: j.salary || undefined,
    description: stripHtml(j.description).slice(0, 3500),
    postedAt: normalizeSourceDate(j.publication_date),
    source: "Remotive"
  }));
}

async function fetchHimalayas() {
  const res = await fetchWithTimeout("https://himalayas.app/jobs/api?limit=50", {}, 5000);
  if (!res.ok) throw new Error("Remote jobs feed HTTP " + res.status);
  const data = await res.json();
  if (!Array.isArray(data?.jobs)) throw new Error("Remote jobs feed returned an invalid jobs list");
  const list = data.jobs;
  return list.map(j => {
    const countries = Array.isArray(j.locationRestrictions) ? j.locationRestrictions : null;
    return {
      id: j.guid || j.slug ? `himalayas-${j.guid || j.slug}` : undefined,
      sourceId: j.guid || j.slug,
      title: j.title,
      company: j.companyName || "Himalayas Employer",
      link: j.applicationLink || (j.slug ? `https://himalayas.app/jobs/${j.slug}` : undefined),
      postingUrl: j.slug ? `https://himalayas.app/jobs/${j.slug}` : undefined,
      applyUrl: j.applicationLink,
      location: countries ? countries.join(", ") || "Worldwide" : null,
      eligibleCountries: countries,
      workplaceType: "remote",
      employmentType: j.employmentType,
      timezoneRestrictions: j.timezoneRestrictions,
      salary: formatPayRange(j.minSalary, j.maxSalary, j.currency, j.salaryPeriod || "annual"),
      description: stripHtml(j.description || j.excerpt).slice(0, 3500),
      postedAt: normalizeSourceDate(j.pubDate),
      source: "Himalayas"
    };
  });
}

async function fetchJobicy() {
  const res = await fetchWithTimeout("https://jobicy.com/api/v2/remote-jobs?count=40&industry=dev", {}, 5000);
  if (!res.ok) throw new Error("Remote jobs feed HTTP " + res.status);
  const data = await res.json();
  if (!Array.isArray(data?.jobs)) throw new Error("Remote jobs feed returned an invalid jobs list");
  const list = data.jobs;
  return list.map(j => ({
    id: `jobicy-${j.id}`,
    title: j.jobTitle,
    company: j.companyName || "Jobicy Employer",
    link: j.url,
    location: j.jobGeo || null,
    workplaceType: "remote",
    salary: formatPayRange(j.annualSalaryMin, j.annualSalaryMax, j.salaryCurrency, "annual"),
    description: stripHtml(j.jobDescription || j.jobExcerpt).slice(0, 3500),
    postedAt: normalizeSourceDate(j.pubDate),
    source: "Jobicy"
  }));
}

async function fetchRemoteOK() {
  const res = await fetchWithTimeout("https://remoteok.com/api", {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; JobBot/2.0)" }
  }, 6000);
  if (!res.ok) throw new Error("Remote jobs feed HTTP " + res.status);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error("RemoteOK returned an invalid jobs list");
  const list = data.filter(x => x && x.id && x.position);
  return list.slice(0, 50).map(j => ({
    id: `remoteok-${j.id}`,
    title: j.position,
    company: j.company || "RemoteOK Employer",
    link: j.apply_url || j.url,
    postingUrl: j.url,
    applyUrl: j.apply_url,
    location: j.location || null,
    workplaceType: "remote",
    salary: formatPayRange(j.salary_min, j.salary_max, j.salary_currency),
    description: stripHtml(j.description).slice(0, 3500),
    postedAt: normalizeSourceDate(j.date ?? j.epoch),
    source: "RemoteOK"
  }));
}

export const remoteAPISources = [
  { name: "Remotive", fn: fetchRemotive },
  { name: "Himalayas", fn: fetchHimalayas },
  { name: "Jobicy", fn: fetchJobicy },
  { name: "RemoteOK", fn: fetchRemoteOK }
];

export async function fetchRemoteAPIJobs() {
  const results = await Promise.allSettled(remoteAPISources.map(source => source.fn()));

  const jobs = [];
  for (const res of results) {
    if (res.status === "fulfilled" && Array.isArray(res.value)) {
      jobs.push(...res.value);
    }
  }
  return jobs;
}
