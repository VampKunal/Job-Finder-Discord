import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { FIVE_MINUTES_MS, pollIntervalMs, startPollSchedule } from "../src/poll_scheduler.js";

test("starts polls automatically every five minutes while an earlier delivery is still pending", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1_700_000_000_000 });
  const base = Date.now();
  const starts = [];
  const finishFetching = [];
  const finishDelivering = [];
  const schedule = startPollSchedule({
    name: "Mock discovery",
    poll(done) {
      starts.push(Date.now());
      finishFetching.push(done);
      return new Promise(resolve => finishDelivering.push(resolve));
    }
  });

  try {
    await setImmediate();
    assert.deepEqual(starts, [base]);
    finishFetching[0]();
    t.mock.timers.tick(FIVE_MINUTES_MS - 1);
    await setImmediate();
    assert.equal(starts.length, 1);
    t.mock.timers.tick(1);
    await setImmediate();
    assert.deepEqual(starts, [base, base + FIVE_MINUTES_MS]);
    assert.equal(schedule.status().nextPollAt.getTime(), base + 2 * FIVE_MINUTES_MS);

    finishDelivering[0]();
    t.mock.timers.tick(FIVE_MINUTES_MS);
    await setImmediate();
    assert.equal(starts.length, 2, "an older delivery must not unlock a newer source fetch");
    assert.equal(schedule.status().skippedAt.getTime(), base + 2 * FIVE_MINUTES_MS);

    finishFetching[1]();
    t.mock.timers.tick(FIVE_MINUTES_MS);
    await setImmediate();
    assert.deepEqual(starts, [base, base + FIVE_MINUTES_MS, base + 3 * FIVE_MINUTES_MS]);
  } finally {
    schedule.stop();
    finishDelivering.forEach(resolve => resolve());
  }
  t.mock.timers.tick(FIVE_MINUTES_MS);
  await setImmediate();
  assert.equal(starts.length, 3);
});

test("invalid intervals fall back to five minutes and a failed poll releases its slot", async t => {
  assert.equal(pollIntervalMs(""), FIVE_MINUTES_MS);
  assert.equal(pollIntervalMs("-1"), FIVE_MINUTES_MS);
  assert.equal(pollIntervalMs("15"), 15 * 60_000);
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  let runs = 0;
  const schedule = startPollSchedule({
    name: "Mock failure recovery",
    async poll() {
      if (++runs === 1) throw new Error("Fixture source error");
    }
  });
  try {
    await setImmediate();
    t.mock.timers.tick(FIVE_MINUTES_MS);
    await setImmediate();
    assert.equal(runs, 2);
  } finally {
    schedule.stop();
  }
});
