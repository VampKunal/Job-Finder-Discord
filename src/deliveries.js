import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { MongoBulkWriteError } from "mongodb";
import { findSeenKeys, getDeliveryDatabase, getJobKeys } from "./dedup.js";

const CLAIM_MS = 10 * 60 * 1000;
const HISTORY_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_RETRY_MS = 30 * 1000;
const LOCAL_PATH = resolve("data", "discord_deliveries.json");
const DATE_FIELDS = ["queuedAt", "firstSeenAt", "confirmedAt", "nextAttemptAt", "claimUntil", "startedAt", "expiresAt"];
let localDeliveries;
let collectionPromise;

function getLocalDeliveries() {
  if (localDeliveries) return localDeliveries;
  let entries;
  try {
    entries = JSON.parse(readFileSync(LOCAL_PATH, "utf8"),
      (key, value) => DATE_FIELDS.includes(key) ? new Date(value) : value);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    entries = [];
  }
  localDeliveries = new Map(entries.map(entry => [entry._id, entry]));
  const needsUpgrade = entries.filter(entry => entry.job && entry.identityVersion !== 2);
  if (needsUpgrade.length) {
    const reserved = new Set(entries.filter(entry => !entry.job || entry.identityVersion === 2).flatMap(entry => entry.keys));
    for (const entry of needsUpgrade.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))) {
      const keys = getJobKeys(entry.job);
      if (keys.some(key => reserved.has(key))) {
        entry.state = "skipped";
        entry.expiresAt = new Date(Date.now() + HISTORY_MS);
        entry.keys = [`delivery:${entry._id}`];
      } else {
        for (const key of keys) reserved.add(key);
        entry.keys = keys.length ? keys : [`delivery:${entry._id}`];
      }
      entry.identityVersion = 2;
    }
    saveLocalDeliveries();
  }
  return localDeliveries;
}

function saveLocalDeliveries() {
  const temporaryPath = `${LOCAL_PATH}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dirname(LOCAL_PATH), { recursive: true });
    writeFileSync(temporaryPath, JSON.stringify(Array.from(localDeliveries.values())), { flag: "wx" });
    renameSync(temporaryPath, LOCAL_PATH);
  } catch (error) {
    // Reload committed state after a failed write before attempting another transition.
    localDeliveries = undefined;
    try { rmSync(temporaryPath, { force: true }); } catch {}
    throw error;
  }
}

async function getCollection() {
  const db = await getDeliveryDatabase();
  if (!db) return null;

  collectionPromise ??= (async () => {
    const deliveries = db.collection("discord_deliveries", { writeConcern: { w: "majority" } });
    // A unique multikey index atomically reserves every known identity of the listing.
    await deliveries.createIndex({ keys: 1 }, { unique: true });
    await deliveries.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await deliveries.createIndex({ state: 1, nextAttemptAt: 1 });
    await deliveries.createIndex({ state: 1, claimUntil: 1 });
    // Stored queue entries still contain their original links. Re-key them before accepting new copies.
    const old = deliveries.find({ identityVersion: { $exists: false }, job: { $exists: true } }).sort({ startedAt: -1 });
    for await (const entry of old) {
      const match = { _id: entry._id, state: entry.state, identityVersion: { $exists: false } };
      const keys = getJobKeys(entry.job);
      try {
        await deliveries.updateOne(match, { $set: { identityVersion: 2, keys: keys.length ? keys : [`delivery:${entry._id}`] } });
      } catch (error) {
        if (error.code !== 11000) throw error;
        await deliveries.updateOne(match, { $set: { identityVersion: 2, state: "skipped", expiresAt: new Date(Date.now() + HISTORY_MS) } });
      }
    }
    return deliveries;
  })().catch(error => {
    collectionPromise = undefined;
    throw error;
  });
  return collectionPromise;
}

function groupJobs(jobs) {
  const groups = new Set();
  const owners = new Map();
  for (const job of jobs) {
    const keys = getJobKeys(job);
    if (!keys.length) continue;
    const matches = new Set(keys.map(key => owners.get(key)).filter(Boolean));
    const first = matches.values().next().value;
    const group = first || { job, keys: new Set() };
    groups.add(group);
    for (const match of matches) {
      if (match === group) continue;
      for (const key of match.keys) group.keys.add(key);
      groups.delete(match);
    }
    for (const key of keys) group.keys.add(key);
    for (const key of group.keys) owners.set(key, group);
  }
  return Array.from(groups, group => ({ job: group.job, keys: [...group.keys] }));
}

function isUnsent(entry) {
  return entry.state === "queued" || entry.state === "claimed";
}

function chooseOwner(owners) {
  return owners.sort((a, b) => Number(isUnsent(a)) - Number(isUnsent(b)) ||
    (a.queuedAt ?? 0) - (b.queuedAt ?? 0) || a._id.localeCompare(b._id))[0];
}

export async function enqueueDeliveries(jobs, firstSeenAt = new Date()) {
  if (!jobs.length) return;
  const groups = groupJobs(jobs);
  if (!groups.length) return;
  const col = await getCollection();
  const queuedAt = new Date();
  const seen = await findSeenKeys(groups.flatMap(group => group.keys), { strict: true });
  const entries = groups.map(group => {
    const common = { _id: randomUUID(), keys: group.keys, identityVersion: 2, queuedAt, firstSeenAt };
    return group.keys.some(key => seen.has(key))
      ? { ...common, state: "sent", expiresAt: new Date(queuedAt.getTime() + HISTORY_MS) }
      : { ...common, state: "queued", job: group.job };
  });

  if (col) {
    try {
      await col.insertMany(entries, { ordered: false });
    } catch (error) {
      const duplicatesOnly = error instanceof MongoBulkWriteError && error.code === 11000 &&
        error.writeErrors.length > 0 && error.writeErrors.every(write => write.code === 11000) &&
        !error.result.getWriteConcernError();
      if (!duplicatesOnly) throw error;
      // Retain aliases learned from a duplicate so future sightings can match either link.
      const conflicts = error.writeErrors.map(write => entries[write.index]);
      const matches = await col.find({ keys: { $in: conflicts.flatMap(entry => entry.keys) } },
        { projection: { keys: 1, state: 1, queuedAt: 1 } }).toArray();
      const byKey = new Map(matches.flatMap(entry => entry.keys.map(key => [key, entry])));
      for (const { keys, state, expiresAt } of conflicts) {
        const owners = [...new Set(keys.map(key => byKey.get(key)).filter(Boolean))];
        if (owners.length === 0) continue;
        const owner = chooseOwner(owners);
        const duplicates = owners.filter(entry => (entry !== owner || state === "sent") && isUnsent(entry));
        if (duplicates.length) {
          await col.updateMany({ _id: { $in: duplicates.map(entry => entry._id) }, state: { $in: ["queued", "claimed"] } },
            { $set: { state: "duplicate", expiresAt: expiresAt ?? new Date(queuedAt.getTime() + HISTORY_MS) },
              $unset: { job: "", claimToken: "", claimUntil: "" } });
        }
        const reserved = new Set(owners.flatMap(entry => entry.keys));
        const aliases = keys.filter(key => !reserved.has(key));
        if (!aliases.length) continue;
        try {
          await col.updateOne({ _id: owner._id }, { $addToSet: { keys: { $each: aliases } } });
        } catch (aliasError) {
          if (aliasError.code !== 11000) throw aliasError;
        }
      }
    }
    return;
  }

  const local = getLocalDeliveries();
  const reserved = new Map();
  let changed = false;
  for (const [id, entry] of local) {
    if (entry.expiresAt && entry.expiresAt <= queuedAt) changed = local.delete(id);
    else for (const key of entry.keys) reserved.set(key, entry);
  }
  for (const entry of entries) {
    const owners = [...new Set(entry.keys.map(key => reserved.get(key)).filter(Boolean))];
    if (owners.length) {
      const owner = chooseOwner(owners);
      for (const copy of owners) {
        if ((copy === owner && entry.state !== "sent") || !isUnsent(copy)) continue;
        copy.state = "duplicate";
        copy.expiresAt = entry.expiresAt ?? new Date(queuedAt.getTime() + HISTORY_MS);
        delete copy.job;
        delete copy.claimToken;
        delete copy.claimUntil;
        changed = true;
      }
      for (const key of entry.keys) {
        if (reserved.has(key)) continue;
        owner.keys.push(key);
        reserved.set(key, owner);
        changed = true;
      }
      continue;
    }
    for (const key of entry.keys) reserved.set(key, entry);
    local.set(entry._id, entry);
    changed = true;
  }
  if (changed) saveLocalDeliveries();
}

function isReady(entry, now) {
  return entry?.state === "queued" ||
    (entry?.state === "claimed" && entry.claimUntil <= now) ||
    (entry?.state === "retry" && entry.nextAttemptAt <= now);
}

export async function listReadyDeliveries() {
  const col = await getCollection();
  const now = new Date();
  if (col) {
    return col.find({ $or: [
      { state: "queued" },
      { state: "claimed", claimUntil: { $lte: now } },
      { state: "retry", nextAttemptAt: { $lte: now } }
    ] }, { projection: { job: 1, state: 1, queuedAt: 1, firstSeenAt: 1, nextAttemptAt: 1 } }).toArray();
  }
  return Array.from(getLocalDeliveries().values()).filter(entry => isReady(entry, now)).map(entry => ({ ...entry }));
}

export async function claimDelivery({ _id, state, firstSeenAt, queuedAt }) {
  const col = await getCollection();
  const now = new Date();
  const retry = state === "retry";
  const fields = retry
    ? { state: "sending", startedAt: now }
    : { state: "claimed", claimToken: randomUUID(), claimUntil: new Date(now.getTime() + CLAIM_MS) };
  fields.firstSeenAt = firstSeenAt ?? queuedAt ?? now;

  if (col) {
    const match = retry
      ? { state: "retry", nextAttemptAt: { $lte: now } }
      : { $or: [{ state: "queued" }, { state: "claimed", claimUntil: { $lte: now } }] };
    return col.findOneAndUpdate({ _id, ...match },
      { $set: fields, $unset: { nextAttemptAt: "" } }, { returnDocument: "after" });
  }

  const current = getLocalDeliveries().get(_id);
  if (!isReady(current, now) || retry !== (current.state === "retry")) return null;
  Object.assign(current, fields);
  delete current.nextAttemptAt;
  saveLocalDeliveries();
  return { ...current };
}

async function updateClaim({ _id, claimToken }, fields) {
  const col = await getCollection();
  const now = new Date();
  if (col) {
    const result = await col.updateOne(
      { _id, state: "claimed", claimToken, claimUntil: { $gt: now } },
      { $set: fields, $unset: { claimToken: "", claimUntil: "" } }
    );
    return result.matchedCount === 1;
  }

  const current = getLocalDeliveries().get(_id);
  if (current?.state !== "claimed" || current.claimToken !== claimToken || current.claimUntil <= now) return false;
  Object.assign(current, fields);
  delete current.claimToken;
  delete current.claimUntil;
  saveLocalDeliveries();
  return true;
}

export function beginDelivery(claim, payload, scoringMethod) {
  return updateClaim(claim, { state: "sending", payload, scoringMethod, startedAt: new Date() });
}

export function releaseClaim(claim) {
  return updateClaim(claim, { state: "queued", queuedAt: new Date() });
}

export function skipDelivery(claim) {
  return updateClaim(claim, { state: "skipped", expiresAt: new Date(Date.now() + HISTORY_MS) });
}

export async function finishDelivery(id, outcome) {
  const col = await getCollection();
  const now = Date.now();
  const fields = { state: outcome.state };
  const discard = {};
  if (outcome.state === "sent") {
    fields.messageId = outcome.messageId;
    fields.confirmedAt = outcome.confirmedAt;
    fields.deliveryMs = outcome.deliveryMs;
    fields.webhookMs = outcome.webhookMs;
    fields.source = outcome.source;
    fields.expiresAt = new Date(now + HISTORY_MS);
    discard.job = "";
    discard.payload = "";
  } else if (outcome.state === "skipped") {
    fields.expiresAt = new Date(now + HISTORY_MS);
    discard.job = "";
    discard.payload = "";
  } else if (outcome.state === "retry") {
    fields.nextAttemptAt = new Date(now + Math.max(MIN_RETRY_MS, outcome.retryAfterMs));
  } else if (outcome.state === "rejected") {
    fields.state = "queued";
    fields.queuedAt = new Date(now);
    discard.payload = "";
  }

  if (col) {
    const update = { $set: fields };
    if (Object.keys(discard).length) update.$unset = discard;
    await col.updateOne({ _id: id, state: "sending" }, update);
  } else {
    const delivery = getLocalDeliveries().get(id);
    Object.assign(delivery, fields);
    for (const key of Object.keys(discard)) delete delivery[key];
    saveLocalDeliveries();
  }
}
