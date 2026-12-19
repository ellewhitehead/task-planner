const token = process.env.SCHEDULER_TOKEN;
if (!token) {
  console.error("Backup trigger requires SCHEDULER_TOKEN");
  process.exitCode = 1;
} else {
  try {
    const response = await fetch("http://127.0.0.1:3001/internal/jobs/backup", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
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
