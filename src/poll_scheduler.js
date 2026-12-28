export const FIVE_MINUTES_MS = 5 * 60 * 1000;

export function pollIntervalMs(value) {
  const minutes = Number(value);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : FIVE_MINUTES_MS;
}

export function startPollSchedule({ name, intervalMs = FIVE_MINUTES_MS, poll }) {
  let currentPoll;
  let startedAt;
  let sourcesFinishedAt;
  let skippedAt;
  let nextPollAt;

  function tick() {
    const now = new Date();
    nextPollAt = new Date(now.getTime() + intervalMs);
    if (currentPoll) {
      skippedAt = now;
      console.warn(`[${name}] Scheduled poll skipped. The previous source fetch is still running.`);
      return;
    }

    const ticket = {};
    currentPoll = ticket;
    startedAt = now;
    console.log(`[${name}] Scheduled poll started at ${now.toISOString()}`);

    function sourcesSettled() {
      if (currentPoll !== ticket) return;
      sourcesFinishedAt = new Date();
      currentPoll = null;
    }

    // Delivery can continue after intake finishes. A slow webhook cannot occupy the poll slot.
    void Promise.resolve().then(() => poll(sourcesSettled)).catch(error => {
      console.error(`[${name}] Poll failed: ${error.message}`);
    }).finally(sourcesSettled);
  }

  const timer = setInterval(tick, intervalMs);
  tick();
  return {
    stop: () => clearInterval(timer),
    status: () => ({ name, intervalMs, startedAt, sourcesFinishedAt, nextPollAt, skippedAt })
  };
}
