/**
 * Main Single-Run Script for Job Discovery Bot v2
 * Polls sources once and delivers their results as each source finishes.
 */

import "dotenv/config";
import { runSourceCycle } from "./source_cycle.js";
import { deepSources, getFastSources } from "./source_list.js";

async function main() {
  console.log(`====================================================`);
  console.log(`[Job Bot v2] 🇮🇳 India-Fresher Single-Run Discovery`);
  console.log(`[Job Bot v2] Started: ${new Date().toISOString()}`);
  console.log(`====================================================`);

  await runSourceCycle([...getFastSources(), ...deepSources], "Single Run");
  process.exit(0);
}

main().catch((err) => {
  console.error(`[Fatal Error] Single run crashed:`, err);
  process.exit(1);
});
