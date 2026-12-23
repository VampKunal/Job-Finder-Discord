import "dotenv/config";
import { MongoClient } from "mongodb";
import { getJobKeys } from "./job_identity.js";
import fs from "fs";
import path from "path";

export { getJobKeys, normalizeUrl } from "./job_identity.js";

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

export async function getDeliveryDatabase() {
  if (!process.env.MONGODB_URI) return null;
  const seen = await getCollection();
  if (!seen) throw new Error("MongoDB is unavailable. Discord delivery paused to prevent duplicate sends.");
  return mongoClient.db(process.env.MONGODB_DB_NAME || "job_bot");
}

export async function findSeenKeys(keys, { strict = false } = {}) {
  if (keys.length === 0) return new Set();
  const col = await getCollection();
  if (!col && strict && process.env.MONGODB_URI) {
    throw new Error("MongoDB is unavailable. Cannot check delivery history.");
  }
  const seen = new Set(keys.filter(key => inMemoryCache.has(key)));
  const unknown = [...new Set(keys.filter(key => !seen.has(key)))];
  if (col && unknown.length) {
    try {
      const existingDocs = await col
        .find({ key: { $in: unknown } }, { projection: { key: 1 } })
        .toArray();

      for (const doc of existingDocs) {
        seen.add(doc.key);
        inMemoryCache.add(doc.key);
      }
    } catch (err) {
      if (strict) throw err;
      console.warn(`[Dedup] MongoDB bulk query error: ${err.message}. Relying on local cache.`);
    }
  }
  return seen;
}

export async function filterUnseenJobs(jobs = [], options) {
  const candidates = (jobs || []).map(job => ({ job, keys: getJobKeys(job) }));
  const seen = await findSeenKeys(candidates.flatMap(candidate => candidate.keys), options);
  return candidates.filter(({ keys }) => {
    if (!keys.length || keys.some(key => seen.has(key))) return false;
    for (const key of keys) seen.add(key);
    return true;
  }).map(candidate => candidate.job);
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
      fs.mkdirSync(path.dirname(BACKUP_PATH), { recursive: true });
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
