import { getATSSources } from "./sources/ats.js";
import { fetchDevToJobs } from "./sources/devto_jobs.js";
import { fetchFreshersworldJobs } from "./sources/freshersworld.js";
import { fetchHNHiringJobs } from "./sources/hn_hiring.js";
import { indiaAggregatorSources } from "./sources/india_aggregators.js";
import { fetchInternDoorJobs } from "./sources/interndoor.js";
import { linkedInSources } from "./sources/linkedin.js";
import { remoteAPISources } from "./sources/remote_apis.js";
import { unstopSources } from "./sources/unstop.js";
import { fetchWellfoundJobs } from "./sources/wellfound.js";

export function getFastSources() {
  return [
    ...linkedInSources,
    ...unstopSources,
    ...getATSSources(),
    { name: "InternDoor", fn: fetchInternDoorJobs },
    ...remoteAPISources,
    { name: "Dev.to", fn: fetchDevToJobs },
    { name: "HN Who's Hiring", fn: fetchHNHiringJobs }
  ].map(source => ({ timeoutMs: 15_000, ...source }));
}

export const deepSources = [
  ...indiaAggregatorSources,
  { name: "Wellfound India", fn: fetchWellfoundJobs },
  { name: "Freshersworld India", fn: fetchFreshersworldJobs }
].map(source => ({ ...source, timeoutMs: 45_000 }));
