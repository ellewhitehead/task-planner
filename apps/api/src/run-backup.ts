import { isOperationId } from "./backup-request.js";

const token = process.env.SCHEDULER_TOKEN;
const args = process.argv.slice(2);
const [mode, operationId] = args;
if (
  args.length !== 0 &&
  (args.length !== 2 || mode !== "--pre-deploy" || !isOperationId(operationId))
) {
  console.error("Usage: run-backup.js [--pre-deploy <UUID v4>]");
  process.exitCode = 1;
} else if (!token) {
  console.error("Backup trigger requires SCHEDULER_TOKEN");
  process.exitCode = 1;
} else {
  try {
    const response = await fetch("http://127.0.0.1:3001/internal/jobs/backup", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        ...(mode === "--pre-deploy"
          ? { "content-type": "application/json" }
          : {}),
      },
      ...(mode === "--pre-deploy"
        ? { body: JSON.stringify({ mode: "pre-deploy", operationId }) }
        : {}),
      signal: AbortSignal.timeout(130_000),
    });
    if (!response.ok) {
      console.error(`Backup request failed (HTTP ${response.status})`);
      process.exitCode = 1;
    } else {
      console.log("Backup request succeeded");
    }
  } catch {
    console.error("Backup request failed or timed out");
    process.exitCode = 1;
  }
}
