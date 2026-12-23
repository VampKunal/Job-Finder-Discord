import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { getDeliveryDatabase } from "./dedup.js";

const localPath = resolve("data", "source_status.json");
let localState;

function readLocalState() {
  if (!localState) {
    try {
      localState = new Map(JSON.parse(readFileSync(localPath, "utf8")).map(row => [row._id, row]));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      localState = new Map();
    }
  }
  return localState;
}

function saveLocalState(rows) {
  const temp = `${localPath}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dirname(localPath), { recursive: true });
    writeFileSync(temp, JSON.stringify([...rows.values()]), { flag: "wx" });
    renameSync(temp, localPath);
  } finally {
    rmSync(temp, { force: true });
  }
}

async function getCollection() {
  const db = await getDeliveryDatabase();
  return db?.collection("source_status", { writeConcern: { w: "majority" } });
}

export async function getSourceStates(ids = []) {
  const col = await getCollection();
  if (col) {
    const rows = await col.find(ids.length ? { _id: { $in: ids } } : {}).toArray();
    return new Map(rows.map(row => [row._id, row]));
  }
  const rows = readLocalState();
  return ids.length ? new Map(ids.filter(id => rows.has(id)).map(id => [id, rows.get(id)])) : new Map(rows);
}

export async function recordSourcePoll(source, startedAt, result) {
  const _id = source.id ?? source.name;
  const fields = {
    name: source.name,
    provider: source.provider ?? source.name,
    lastAttemptAt: startedAt,
    status: result.error ? "failed" : result.checkpoint?.resumeCursor != null ? "catching_up" : "ok",
    lastJobCount: result.jobCount,
    durationMs: Math.max(0, result.finishedAt - startedAt)
  };
  if (result.error) {
    fields.lastFailureAt = result.finishedAt;
    fields.lastError = result.error.slice(0, 500);
  } else {
    fields.lastSuccessAt = result.finishedAt;
    fields.consecutiveFailures = 0;
    if (result.checkpoint) fields.checkpoint = result.checkpoint;
  }

  const col = await getCollection();
  if (col) {
    const condition = { _id, $or: [{ lastAttemptAt: { $lte: startedAt } }, { lastAttemptAt: { $exists: false } }] };
    const update = { $set: fields, ...(result.error ? { $inc: { consecutiveFailures: 1 } } : {}) };
    try {
      await col.updateOne(condition, update, { upsert: true });
    } catch (error) {
      if (error.code !== 11000) throw error;
      // A newer overlapping poll may already own this checkpoint.
      await col.updateOne(condition, update);
    }
    return;
  }

  const rows = readLocalState();
  const existing = rows.get(_id);
  if (existing && new Date(existing.lastAttemptAt) > startedAt) return;
  const next = new Map(rows);
  if (result.error) fields.consecutiveFailures = (existing?.consecutiveFailures ?? 0) + 1;
  next.set(_id, { ...existing, ...fields, _id });
  saveLocalState(next);
  localState = next;
}
