const RECENT_ID_LIMIT = 250;

export function pageBudget(name, fallback) {
  const value = Number.parseInt(process.env[name], 10);
  return Number.isNaN(value) ? fallback : Math.min(12, Math.max(3, value));
}

export async function pollPages({ firstCursor, checkpoint, startedAt, maxPages, fetchPage, emit, signal }) {
  const priorIds = new Set(checkpoint?.recentIds ?? []);
  const observed = new Set();
  const emitted = new Set();
  const fingerprints = new Set();
  const buildingCoverage = checkpoint?.coverageStartedAt ?? startedAt.toISOString();
  let cursor = firstCursor;
  let lastCursor = firstCursor;
  let gap = checkpoint?.resumeCursor ?? null;
  let nextCursor = null;

  for (let index = 0; index < maxPages; index++) {
    signal?.throwIfAborted();
    const page = await fetchPage(cursor);
    if (page.nextCursor != null && page.nextCursor <= cursor) throw new Error("Pagination did not advance");
    if (page.ids.length) {
      const fingerprint = JSON.stringify([...page.ids].sort());
      if (fingerprints.has(fingerprint)) throw new Error("Source repeated a page of results");
      fingerprints.add(fingerprint);
    }

    const jobs = page.jobs.filter(job => !emitted.has(job.id));
    for (const id of page.ids) observed.add(id);
    await emit(jobs);
    for (const job of jobs) emitted.add(job.id);

    lastCursor = cursor;
    nextCursor = page.nextCursor;
    if (nextCursor == null) break;

    // Every poll starts at the head. Resume deeper only after reconnecting to known results.
    if (gap != null && (cursor >= gap || nextCursor >= gap || page.ids.some(id => priorIds.has(id)))) {
      nextCursor = Math.max(nextCursor, gap);
      gap = null;
    } else if (index > 0 && checkpoint?.resumeCursor == null && page.ids.length && page.ids.every(id => priorIds.has(id))) {
      nextCursor = null;
      break;
    }
    cursor = nextCursor;
  }

  const recentIds = [...new Set([...observed, ...priorIds])].slice(0, RECENT_ID_LIMIT);
  if (nextCursor == null) return { recentIds, coveredAt: startedAt.toISOString(), resumeCursor: null };
  // Re-read the last page after a capped run to tolerate ordinary result movement.
  return {
    recentIds,
    coveredAt: checkpoint?.coveredAt ?? null,
    coverageStartedAt: buildingCoverage,
    resumeCursor: lastCursor === firstCursor ? nextCursor : lastCursor
  };
}
