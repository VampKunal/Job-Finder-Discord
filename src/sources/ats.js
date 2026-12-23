/**
 * Greenhouse and Lever ATS public JSON endpoint fetchers (Optimized)
 * Fetches listings for target companies defined in companies.json
 */

import fs from "fs";
import path from "path";
import { fetchWithTimeout } from "../tools/fetch.js";
import { formatPayRange, normalizeSourceDate } from "../job_facts.js";

function loadCompanies() {
  const filePath = path.resolve(process.cwd(), "companies.json");
  if (fs.existsSync(filePath)) {
    const data = fs.readFileSync(filePath, "utf-8");
    return JSON.parse(data);
  }
  return [];
}

async function fetchGreenhouseCompany(company) {
  const url = `https://boards-api.greenhouse.io/v1/boards/${company.greenhouse}/jobs?content=true`;
  const res = await fetchWithTimeout(url, {}, 6000);
  if (!res.ok) throw new Error("ATS HTTP " + res.status);
  const data = await res.json();
  if (!Array.isArray(data?.jobs)) throw new Error("Greenhouse returned an invalid jobs list");
  const jobs = data.jobs;

  return jobs.map(j => ({
    id: j.id == null ? undefined : `gh-${company.greenhouse}-${j.id}`,
    sourceId: j.id == null ? undefined : `${company.greenhouse}/${j.id}`,
    title: j.title,
    company: company.name,
    link: j.absolute_url,
    location: j.location?.name || null,
    description: (j.content || "").replace(/<[^>]*>?/gm, ""),
    postedAt: normalizeSourceDate(j.first_published_at ?? j.published_at),
    updatedAt: normalizeSourceDate(j.updated_at),
    source: `Greenhouse (${company.name})`
  }));
}

async function fetchLeverCompany(company) {
  const url = `https://api.lever.co/v0/postings/${company.lever}?mode=json`;
  const res = await fetchWithTimeout(url, {}, 6000);
  if (!res.ok) throw new Error("ATS HTTP " + res.status);
  const jobs = await res.json();
  if (!Array.isArray(jobs)) throw new Error("Lever returned an invalid jobs list");

  return jobs.map(j => ({
    id: j.id == null ? undefined : `lever-${company.lever}-${j.id}`,
    sourceId: j.id == null ? undefined : `${company.lever}/${j.id}`,
    title: j.text || "Software Role",
    company: company.name,
    link: j.hostedUrl || j.applyUrl,
    applyUrl: j.applyUrl,
    location: j.categories?.location || null,
    locationCountry: j.country || undefined,
    workplaceType: j.workplaceType,
    salary: formatPayRange(j.salaryRange?.min, j.salaryRange?.max, j.salaryRange?.currency, j.salaryRange?.interval),
    description: (j.descriptionPlain || j.description || "").replace(/<[^>]*>?/gm, ""),
    postedAt: normalizeSourceDate(j.publishedAt ?? j.postedAt),
    createdAt: normalizeSourceDate(j.createdAt),
    source: `Lever (${company.name})`
  }));
}

async function fetchAshbyCompany(company) {
  const url = `https://api.ashbyhq.com/posting-api/job-board/${company.ashby}?includeCompensation=true`;
  const res = await fetchWithTimeout(url, {}, 6000);
  if (!res.ok) throw new Error("ATS HTTP " + res.status);
  const data = await res.json();
  if (!Array.isArray(data?.jobs)) throw new Error("Ashby returned an invalid jobs list");
  const jobs = data.jobs;

  return jobs
    .filter(j => j.isListed !== false)
    .map(j => {
      const secondary = Array.isArray(j.secondaryLocations) ? j.secondaryLocations : [];
      const address = j.address?.postalAddress;
      const locations = [j.location || address?.addressCountry,
        ...secondary.map(place => place.location || place.address?.addressCountry)].filter(Boolean);
      return {
        id: j.id == null ? undefined : `ashby-${company.ashby}-${j.id}`,
        sourceId: j.id == null ? undefined : `${company.ashby}/${j.id}`,
        title: j.title || "Software Role",
        company: company.name,
        link: j.jobUrl || j.applyUrl,
        applyUrl: j.applyUrl,
        location: locations.join("; ") || null,
        locationCountry: secondary.length ? undefined : address?.addressCountry,
        workplaceType: j.workplaceType || (j.isRemote ? "remote" : undefined),
        salary: j.compensation?.scrapeableCompensationSalarySummary,
        description: (j.descriptionPlain || (j.descriptionHtml || "").replace(/<[^>]*>?/gm, "")).slice(0, 3500),
        postedAt: normalizeSourceDate(j.publishedAt),
        source: `Ashby (${company.name})`
      };
    });
}

export function getATSSources() {
  const providers = [
    ["greenhouse", "Greenhouse", fetchGreenhouseCompany],
    ["lever", "Lever", fetchLeverCompany],
    ["ashby", "Ashby", fetchAshbyCompany]
  ];
  return loadCompanies().flatMap(company => providers
    .filter(([key]) => company[key])
    .map(([, name, fetchJobs]) => ({ name: `${name} (${company.name})`, fn: () => fetchJobs(company) })));
}

export async function fetchATSJobs() {
  const results = await Promise.allSettled(getATSSources().map(source => source.fn()));
  const allJobs = [];

  for (const res of results) {
    if (res.status === "fulfilled" && Array.isArray(res.value)) {
      allJobs.push(...res.value);
    }
  }

  return allJobs;
}
