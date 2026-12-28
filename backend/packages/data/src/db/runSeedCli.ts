import { logger } from "./logger.js";
import { createPool } from "./pool.js";
import { formatSeedLine, runSeed } from "./runSeed.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set");
}

const pool = createPool(connectionString, { role: "alldots_data" });
try {
  for (const result of await runSeed(pool)) console.log(formatSeedLine(result));
} finally {
  try {
    await pool.end();
  } catch (err) {
    const name = err instanceof Error ? err.name : typeof err;
    logger.error({ errName: name }, "Failed to end the seed pool");
  }
}
