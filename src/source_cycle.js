import { createPipelineRun } from "./pipeline.js";
import { getSourceStates, recordSourcePoll } from "./source_state.js";

async function fetchSource(source, context, controller) {
  const timeoutMs = source.timeoutMs ?? 15_000;
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => source.fn(context)),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`Source timed out after ${timeoutMs}ms`);
          controller.abort(error);
          reject(error);
        }, timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function runSourceCycle(sources, cycleName, { onSourcesSettled } = {}) {
  const pipeline = createPipelineRun(cycleName);
  await pipeline.submit([]);
  const paginated = sources.filter(source => source.paginated);
  const history = paginated.length ? getSourceStates(paginated.map(source => source.id ?? source.name)) : null;
  const internalErrors = [];

  async function poll(source) {
    const previous = source.paginated ? (await history).get(source.id ?? source.name) : null;
    const startedAt = new Date();
    const controller = new AbortController();
    let jobCount = 0;
    let intakeError;
    let pendingIntake;
    let checkpoint;
    let failure;
    const emit = async jobs => {
      controller.signal.throwIfAborted();
      if (!Array.isArray(jobs)) throw new Error("Source returned an invalid job list");
      if (jobs.length === 0) return;
      try {
        pendingIntake = pipeline.submit(jobs, new Date());
        await pendingIntake;
        jobCount += jobs.length;
      } catch (error) {
        intakeError = error;
        throw error;
      }
    };

    try {
      const data = await fetchSource(source, { checkpoint: previous?.checkpoint, startedAt, emit, signal: controller.signal }, controller);
      if (source.paginated) checkpoint = data;
      else await emit(data);
    } catch (error) {
      // A page accepted just before a timeout must finish queuing before this run exits.
      await pendingIntake?.catch(() => {});
      if (error?.partialJobs?.length && !controller.signal.aborted) await emit(error.partialJobs);
      failure = (error instanceof Error ? error.message : String(error)) || "Unknown source error";
      console.warn(`[${cycleName}] ${source.name}: ${failure}`);
    }

    if (intakeError) throw intakeError;
    const finishedAt = new Date();
    await recordSourcePoll(source, startedAt, { finishedAt, jobCount, checkpoint, error: failure });
    if (!failure && (jobCount || checkpoint?.resumeCursor != null)) {
      const coverage = checkpoint?.resumeCursor != null ? ", catch-up pending" : "";
      console.log(`[${cycleName}] ${source.name}: ${jobCount} jobs in ${finishedAt - startedAt}ms${coverage}`);
    }
  }

  async function attempt(source) {
    try { await poll(source); }
    catch (error) { internalErrors.push(error); }
  }

  // Keep LinkedIn requests bounded while unrelated providers and boards run independently.
  const linkedin = sources.filter(source => source.provider === "LinkedIn");
  let nextLinkedIn = 0;
  const workers = Array.from({ length: Math.min(8, linkedin.length) }, async () => {
    while (nextLinkedIn < linkedin.length) await attempt(linkedin[nextLinkedIn++]);
  });
  await Promise.all([...workers, ...sources.filter(source => source.provider !== "LinkedIn").map(attempt)]);
  onSourcesSettled?.();

  const result = await pipeline.finish();
  if (internalErrors.length) throw internalErrors[0];
  return result;
}
