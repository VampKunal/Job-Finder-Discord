import { createHash } from "node:crypto";

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const TRACKING = new Set(["fbclid", "gclid", "msclkid", "gh_src", "lever-source", "trk", "trackingid"]);
const GENERIC_PATH = /^\/(?:apply|application|careers?|jobs?|openings|positions|postings)\/?$/i;
const JOB_PARAMETER = /^(?:id|job(?:_?id)?|gh_jid|posting(?:_?id)?|position(?:_?id)?|requisition_?id|req_?id|jk)$/i;

function parseJobUrl(value) {
  if (typeof value !== "string") return null;
  const url = URL.parse(value.trim());
  return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url : null;
}

export function normalizeUrl(value) {
  const url = parseJobUrl(value);
  if (!url) return null;
  for (const name of [...url.searchParams.keys()]) {
    const key = name.toLowerCase();
    if (TRACKING.has(key) || key.startsWith("utm_")) url.searchParams.delete(name);
  }
  url.searchParams.sort();
  // Hash routes and unrecognized query parameters may select different openings.
  if (/^#(?:apply|description|details)$/i.test(url.hash)) url.hash = "";
  return url.href;
}

function providerUrlKeys(url) {
  const host = url.hostname;
  const parts = url.pathname.split("/").filter(Boolean);
  const id = parts.at(-1);
  const greenhouse = /^(?:(?:job-)?boards|boards-api)(?:\.eu)?\.greenhouse\.io$/.test(host);
  const greenhouseId = url.searchParams.get("gh_jid") ||
    (greenhouse && (parts.at(-2) === "jobs" ? id : url.searchParams.get("token")));
  if (/^\d+$/.test(greenhouseId)) {
    const board = greenhouse && (parts.at(-2) === "jobs" ? parts.at(-3) : url.searchParams.get("for"));
    return [`greenhouse:post:${greenhouseId}`, ...(board ? [`gh-${board}-${greenhouseId}`] : [])];
  }

  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) {
    if (parts[0] === "jobs" && parts[1] === "view") {
      const posting = id.match(/(?:^|-)(\d+)$/)?.[1];
      if (posting) return [`linkedin-${posting}`];
    }
  }

  if (UUID.test(parts[1])) {
    const provider = host === "jobs.ashbyhq.com" ? "ashby" : ["jobs.lever.co", "jobs.eu.lever.co"].includes(host) ? "lever" : null;
    if (provider) return [`${provider}:post:${parts[1].toLowerCase()}`, `${provider}-${parts[0]}-${parts[1]}`];
  }
  return [];
}

function sourceKeys(job) {
  const id = typeof job.id === "string" ? job.id.trim() : "";
  const keys = [];
  // Preserve history for adapters whose legacy IDs represent actual postings.
  if (/^gh-.+-\d+$/.test(id)) keys.push(id, `greenhouse:post:${id.split("-").at(-1)}`);
  if (/^(?:linkedin|unstop|remotive|jobicy|remoteok|interndoor|hn)-\d+$/.test(id)) keys.push(id);
  const ats = id.match(/^(lever|ashby)-.+-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i);
  if (ats) keys.push(id, `${ats[1].toLowerCase()}:post:${ats[2].toLowerCase()}`);

  const providerId = ["string", "number"].includes(typeof job.sourceId) ? String(job.sourceId).trim() : "";
  if (providerId && !/^(?:undefined|null)$/i.test(providerId) && typeof job.source === "string") {
    keys.push(`source:${JSON.stringify([job.source.toLowerCase(), providerId])}`);
  }
  return keys;
}

export function getJobKeys(job) {
  const keys = new Set(sourceKeys(job));
  for (const value of [job.link, job.postingUrl, job.applyUrl]) {
    const clean = normalizeUrl(value);
    if (!clean) continue;
    const url = new URL(clean);
    const provider = providerUrlKeys(url);
    for (const key of provider) keys.add(key);
    const hasJobParam = [...url.searchParams].some(([key, id]) => JOB_PARAMETER.test(key) && id);
    if (!provider.length && !url.search && !url.hash && (url.pathname === "/" || GENERIC_PATH.test(url.pathname))) continue;

    // Apply links without a posting identifier may be shared forms for a whole company.
    if (value === job.applyUrl && value !== job.link && value !== job.postingUrl && !provider.length && !hasJobParam) {
      const posting = url.pathname.match(/\/(?:jobs?|postings?|openings|positions)\/([^/]+)/i)?.[1];
      if (!posting || GENERIC_PATH.test(`/${posting}`)) continue;
    }

    keys.add(`url2:${createHash("sha256").update(clean).digest("hex")}`);
  }
  return [...keys];
}
