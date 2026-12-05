import "dotenv/config";
import { MongoClient } from "mongodb";
import crypto from "crypto";
import fs from "fs";
import path from "path";

const inMemoryCache = new Set();
let mongoClient = null;
let seenJobsCol = null;
let initPromise = null;

const BACKUP_PATH = path.resolve(process.cwd(), "data", "seen_jobs_backup.json");

/**
 * Load local fallback cache if available
 */
function loadLocalBackup() {
  try {
    if (fs.existsSync(BACKUP_PATH)) {
      const content = fs.readFileSync(BACKUP_PATH, "utf-8");
      const data = JSON.parse(content);
      if (Array.isArray(data.seenJobs)) {
        for (const k of data.seenJobs) {
          if (k) inMemoryCache.add(k);
        }
      }
    }
  } catch (err) {
    console.warn(`[Dedup] Could not load backup seen jobs: ${err.message}`);
  }
}

// Load local backup on module import
loadLocalBackup();

async function getCollection() {
  if (seenJobsCol) return seenJobsCol;
  if (!process.env.MONGODB_URI) {
    return null;
  }

  if (!initPromise) {
    initPromise = (async () => {
      try {
        mongoClient = new MongoClient(process.env.MONGODB_URI, {
          maxPoolSize: 10,
          serverSelectionTimeoutMS: 5000,
        });
        await mongoClient.connect();
        const db = mongoClient.db(process.env.MONGODB_DB_NAME || "job_bot");
        const col = db.collection("seen_jobs");
        await col.createIndex({ key: 1 }, { unique: true }).catch(() => {});
        // Auto-expire seen keys after 30 days so the free 512MB MongoDB Atlas tier never fills up
        await col.createIndex({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 }).catch(() => {});
        seenJobsCol = col;
        console.log("[Dedup] Connected to MongoDB Atlas deduplication store.");

        // Prime in-memory cache with the 5,000 most recent seen keys
        try {
          const recentDocs = await col
            .find({}, { projection: { key: 1 } })
            .sort({ _id: -1 })
            .limit(5000)
            .toArray();
          for (const doc of recentDocs) {
            if (doc.key) inMemoryCache.add(doc.key);
          }
          console.log(`[Dedup] Primed in-memory cache with ${recentDocs.length} recent keys from MongoDB.`);
        } catch (primeErr) {
          console.warn(`[Dedup] Cache priming error: ${primeErr.message}`);
        }

        return col;
      } catch (err) {
        console.error(`[Dedup] Failed to connect to MongoDB: ${err.message}. Falling back to in-memory/local cache.`);
        initPromise = null;
        return null;
      }
    })();
  }

  return initPromise;
}

/**
 * Normalize company name by stripping legal suffixes, regional designations, and standardizing
 */
export function normalizeCompany(rawCompany) {
  if (!rawCompany || typeof rawCompany !== "string") return "";
  let comp = rawCompany.toLowerCase().trim();

  // Strip parentheticals/delimiters like "AccioJob - Hiring Drives" or "Google (India)"
  comp = comp.replace(/\((?:[^)]+)\)/g, " ");
  if (comp.includes(" - ")) comp = comp.split(" - ")[0].trim();
  if (comp.includes(" | ")) comp = comp.split(" | ")[0].trim();

  // Strip common corporate, recruiter, and regional suffixes
  comp = comp.replace(/\b(private limited|pvt\.?\s*ltd\.?|ltd\.?|limited|inc\.?|llp|corp\.?|corporation|co\.?|llc|gmbh|plc)\b/gi, "");
  comp = comp.replace(/\b(technologies|technology|tech|solutions|services|software|consulting|consultancy|labs|lab|systems|workforce|group|global|india|hiring drives?|careers?|recruitment|staffing)\b/gi, "");
  comp = comp.replace(/[^a-z0-9]/g, "");
  return comp || rawCompany.toLowerCase().replace(/[^a-z0-9]/g, "").substring(0, 15);
}

/**
 * Normalize job title by stripping noise words, brackets, batch years, locations,
 * and standardizing synonyms so reposts/reshares with slight wording changes dedup cleanly.
 */
export function normalizeTitle(rawTitle) {
  if (!rawTitle || typeof rawTitle !== "string") return "";
  let title = rawTitle.toLowerCase().trim();

  // 1. If title uses pipe delimiters (e.g. "Role | Entry Level | Fresher | Skills..."),
  // isolate the primary role component
  if (title.includes("|")) {
    const parts = title.split("|").map(p => p.trim()).filter(Boolean);
    if (parts.length > 0 && parts[0].length >= 3) {
      title = parts[0];
    }
  }

  // 2. Remove bracketed or parenthetical tags like (Fresher), [2025 Batch], (Gurugram), (WFH)
  title = title.replace(/\((?:[^)]+)\)/g, " ");
  title = title.replace(/\[(?:[^\]]+)\]/g, " ");

  // 3. Strip noise words and location/workplace tags
  title = title.replace(/\b(fresher|freshers|immediate joiner|immediate|urgent|hiring|batch|year|months?|off-campus|walk-in|entry-level|entry level|remote|wfh|work from home|india|noida|delhi|gurgaon|gurugram|bangalore|bengaluru|hyderabad|pune|mumbai|hybrid|full-time|full time|part-time|part time|for|in|at|with)\b/gi, " ");
  title = title.replace(/\b(?:202[3-9]|203[0-5])\b/g, " ");

  // 4. Standardize common tech job titles & synonyms
  title = title.replace(/\b(software development engineer|software developer|software engineer|swe)\b/gi, "sde");
  title = title.replace(/\b(sde[\s-]*(?:1|i))\b/gi, "sde1");
  title = title.replace(/\b(front[\s-]*end|ui developer|ui engineer)\b/gi, "frontend");
  title = title.replace(/\b(back[\s-]*end)\b/gi, "backend");
  title = title.replace(/\b(full[\s-]*stack|mern|mean)\b/gi, "fullstack");
  title = title.replace(/\b(generative[\s-]*ai|gen[\s-]*ai)\b/gi, "genai");
  title = title.replace(/\b(machine[\s-]*learning)\b/gi, "ml");
  title = title.replace(/\b(artificial[\s-]*intelligence)\b/gi, "ai");
  title = title.replace(/\b(node\.?js|nodejs)\b/gi, "node");
  title = title.replace(/\b(next\.?js|nextjs)\b/gi, "next");
  title = title.replace(/\b(react\.?js|reactjs)\b/gi, "react");
  title = title.replace(/\b(internship|interns|trainee|apprentice)\b/gi, "intern");
  title = title.replace(/\b(developer|engineers?|dev)\b/gi, "dev");

  // Keep only alphanumeric
  title = title.replace(/[^a-z0-9]/g, "");
  return title || rawTitle.toLowerCase().replace(/[^a-z0-9]/g, "").substring(0, 20);
}

/**
 * Token-sorted title normalization so reordered reshares
 * (e.g. "Node.js Backend Developer" vs "Backend Developer - Node.js") match.
 */
export function normalizeTitleTokens(rawTitle) {
  if (!rawTitle || typeof rawTitle !== "string") return "";
  let title = rawTitle.toLowerCase().trim()
    .replace(/\((?:[^)]+)\)/g, " ")
    .replace(/\[(?:[^\]]+)\]/g, " ")
    .replace(/\b(fresher|freshers|immediate|urgent|hiring|entry-level|entry level|remote|wfh|india|noida|delhi|gurgaon|gurugram|hybrid|full-time|part-time|for|in|at|with|and|or)\b/gi, " ")
    .replace(/\b(software development engineer|software developer|software engineer|swe)\b/gi, "sde")
    .replace(/\b(sde[\s-]*(?:1|i))\b/gi, "sde1")
    .replace(/\b(front[\s-]*end)\b/gi, "frontend")
    .replace(/\b(back[\s-]*end)\b/gi, "backend")
    .replace(/\b(full[\s-]*stack|mern|mean)\b/gi, "fullstack")
    .replace(/\b(generative[\s-]*ai|gen[\s-]*ai)\b/gi, "genai")
    .replace(/\b(node\.?js|nodejs)\b/gi, "node")
    .replace(/\b(internship|interns|trainee)\b/gi, "intern")
    .replace(/\b(developer|engineers?|dev)\b/gi, "dev");

  const tokens = Array.from(new Set(
    title.split(/[^a-z0-9]+/).map(t => t.trim()).filter(t => t.length >= 2)
  )).sort();
  return tokens.join("_");
}

/**
 * Generate stable Title + Company deduplication hash
 */
export function getTitleCompanyKey(job) {
  const comp = normalizeCompany(job.company || "company");
  const title = normalizeTitle(job.title || "title");
  const rawHash = crypto.createHash("md5").update(`${comp}_${title}`).digest("hex").substring(0, 16);
  return `tc_${rawHash}`;
}

/**
 * Generate token-sorted Title + Company deduplication hash (catches reordered reshares)
 */
export function getTokenTitleCompanyKey(job) {
  const comp = normalizeCompany(job.company || "company");
  const tokenTitle = normalizeTitleTokens(job.title || "title");
  if (!comp || !tokenTitle) return null;
  const rawHash = crypto.createHash("md5").update(`${comp}_${tokenTitle}`).digest("hex").substring(0, 16);
  return `tct_${rawHash}`;
}

/**
 * Normalize job URL by stripping tracking parameters, query noise, and fragments
 */
export function normalizeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  try {
    const trimmed = rawUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) return null;

    const parsed = new URL(trimmed);
    parsed.hash = ""; // remove fragment

    // Strip common tracking and referral query parameters
    const dropParams = [
      "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
      "ref", "source", "fbclid", "gclid", "trk", "trackingid", "position",
      "refid", "pagenum", "kid", "sourcetype", "gh_src", "lever-source"
    ];

    for (const key of Array.from(parsed.searchParams.keys())) {
      if (dropParams.includes(key.toLowerCase()) || key.toLowerCase().startsWith("utm_")) {
        parsed.searchParams.delete(key);
      }
    }

    let clean = parsed.toString().toLowerCase();
    // Strip trailing slash
    clean = clean.replace(/\/+$/, "");
    return clean;
  } catch {
    return rawUrl.trim().toLowerCase().replace(/\/+$/, "");
  }
}

/**
 * Generate stable URL deduplication hash
 */
export function getUrlKey(job) {
  const cleanUrl = normalizeUrl(job.link);
  if (!cleanUrl) return null;
  const hash = crypto.createHash("md5").update(cleanUrl).digest("hex").substring(0, 16);
  return `url_${hash}`;
}

/**
 * Get all deduplication keys for a job (ID, Normalized Title+Company, and Normalized URL)
 */
export function getJobKeys(job) {
  const keys = [];

  if (job.id && typeof job.id === "string") {
    keys.push(job.id.trim());
  }

  const tcKey = getTitleCompanyKey(job);
  if (tcKey) {
    keys.push(tcKey);
  }

  const tctKey = getTokenTitleCompanyKey(job);
  if (tctKey && tctKey !== tcKey) {
    keys.push(tctKey);
  }

  const urlKey = getUrlKey(job);
  if (urlKey) {
    keys.push(urlKey);
  }

  return keys;
}

/**
 * Check which jobs haven't been seen before WITHOUT marking them as seen yet.
 * Handles in-batch duplicates, cross-source URL deduplication, and title/company variations.
 */
export async function filterUnseenJobs(jobs) {
  if (!jobs || jobs.length === 0) return [];

  const col = await getCollection();
  const candidateJobs = [];
  const candidateKeys = [];
  const seenInCurrentRun = new Set();

  for (const job of jobs) {
    const keys = getJobKeys(job);
    if (keys.length === 0) continue;

    // Fast check: if any key was already seen in memory or in this current batch run
    const isSeenLocally = keys.some(k => inMemoryCache.has(k) || seenInCurrentRun.has(k));
    if (isSeenLocally) {
      continue;
    }

    // Temporarily mark in current run to prevent intra-batch duplicates
    keys.forEach(k => seenInCurrentRun.add(k));
    candidateJobs.push({ job, keys });
    candidateKeys.push(...keys);
  }

  if (candidateJobs.length === 0) {
    return [];
  }

  // If MongoDB is available, query DB for any existing keys in bulk
  const dbSeenSet = new Set();
  if (col && candidateKeys.length > 0) {
    try {
      const existingDocs = await col
        .find({ key: { $in: candidateKeys } }, { projection: { key: 1 } })
        .toArray();

      for (const doc of existingDocs) {
        dbSeenSet.add(doc.key);
        inMemoryCache.add(doc.key);
      }
    } catch (err) {
      console.warn(`[Dedup] MongoDB bulk query error: ${err.message}. Relying on local cache.`);
    }
  }

  const unseenJobs = [];
  for (const { job, keys } of candidateJobs) {
    if (keys.some(k => dbSeenSet.has(k))) {
      continue;
    }
    unseenJobs.push(job);
  }

  return unseenJobs;
}

/**
 * Mark an array of processed jobs as seen in memory, MongoDB, and local backup.
 */
export async function markJobsAsSeen(jobs) {
  if (!jobs || jobs.length === 0) return;

  const col = await getCollection();
  const uniqueKeysMap = new Map();

  for (const job of jobs) {
    const keys = getJobKeys(job);
    keys.forEach(k => {
      inMemoryCache.add(k);
      if (!uniqueKeysMap.has(k)) {
        uniqueKeysMap.set(k, { key: k, createdAt: new Date() });
      }
    });
  }

  const keysToInsert = Array.from(uniqueKeysMap.values());
  if (col && keysToInsert.length > 0) {
    try {
      const insertRes = await col.insertMany(keysToInsert, { ordered: false });
      console.log(`[Dedup] Saved ${insertRes.insertedCount ?? keysToInsert.length} seen keys to MongoDB.`);
    } catch (err) {
      if (err.code !== 11000 && !err.writeErrors) {
        console.warn(`[Dedup] MongoDB insertMany warning: ${err.message}`);
      } else {
        const inserted = err.result?.nInserted ?? err.insertedCount ?? 0;
        console.log(`[Dedup] Saved ${inserted} new seen keys to MongoDB (duplicates skipped).`);
      }
    }
  }

  try {
    if (keysToInsert.length > 0) {
      const newKeysList = keysToInsert.map(d => d.key);
      let existingBackup = [];
      if (fs.existsSync(BACKUP_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(BACKUP_PATH, "utf-8"));
        existingBackup = Array.isArray(parsed.seenJobs) ? parsed.seenJobs : [];
      }
      const updated = Array.from(new Set([...existingBackup, ...newKeysList]));
      const trimmed = updated.slice(-10000);
      fs.writeFileSync(BACKUP_PATH, JSON.stringify({ seenJobs: trimmed }, null, 2), "utf-8");
    }
  } catch (backupErr) {
    // Non-fatal backup warning
  }
}

/**
 * Filter an array of jobs, returning only jobs that haven't been seen before,
 * and immediately marking them as seen.
 */
export async function deduplicateJobs(jobs) {
  const unseenJobs = await filterUnseenJobs(jobs);
  await markJobsAsSeen(unseenJobs);
  return unseenJobs;
}
