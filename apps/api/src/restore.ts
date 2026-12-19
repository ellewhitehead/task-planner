import { parseBackupKey, decryptSnapshot } from "./backup.js";
const [source, destination] = process.argv.slice(2);
if (!source || !destination || !process.env.BACKUP_KEY)
  throw new Error(
    "Set BACKUP_KEY and supply encrypted source and a new destination path",
  );
await decryptSnapshot(
  source,
  destination,
  parseBackupKey(process.env.BACKUP_KEY),
);
console.log("Backup restored to new SQLite file");
