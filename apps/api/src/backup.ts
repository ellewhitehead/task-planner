import type Database from "better-sqlite3";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  appendFile,
  link,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { type BackupRequest, isOperationId } from "./backup-request.js";

const magic = Buffer.from("HHB1");
const ivLength = 12;
const tagLength = 16;
const retentionMs = 14 * 24 * 60 * 60 * 1000;
const timeoutMs = 120_000;

function remainingTime(deadline: number) {
  const remaining = Math.ceil(deadline - performance.now());
  if (remaining <= 0) throw new Error("Backup timed out");
  return remaining;
}

async function syncPath(path: string) {
  const file = await open(path, "r");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

export interface BackupOptions {
  directory: string;
  key: Buffer;
}

export function parseBackupKey(value: string): Buffer {
  const key = Buffer.from(value, "base64");
  if (key.length !== 32 || key.toString("base64") !== value)
    throw new Error("BACKUP_KEY must be a base64-encoded 32-byte key");
  return key;
}

export async function writeSnapshot(
  sqlite: Database.Database,
  { directory, key }: BackupOptions,
  name: string,
  deadline = performance.now() + timeoutMs,
) {
  remainingTime(deadline);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(tmpdir(), "household-snapshot-"));
  const snapshot = join(temporary, "snapshot.sqlite");
  const target = join(directory, name);
  const partial = join(directory, `.${name}.${randomUUID()}.partial`);
  try {
    remainingTime(deadline);
    await sqlite.backup(snapshot, {
      progress() {
        remainingTime(deadline);
        return 100;
      },
    });
    remainingTime(deadline);
    const iv = randomBytes(ivLength);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(magic);
    await writeFile(partial, Buffer.concat([magic, iv]), {
      mode: 0o600,
      flag: "wx",
    });
    const signal = AbortSignal.timeout(remainingTime(deadline));
    await pipeline(
      createReadStream(snapshot),
      cipher,
      createWriteStream(partial, { flags: "a" }),
      {
        signal,
      },
    );
    await appendFile(partial, cipher.getAuthTag());
    await syncPath(partial);
    remainingTime(deadline);
    await rename(partial, target);
    // Persist the rename before acknowledging a successful backup.
    await syncPath(directory);
  } finally {
    await rm(temporary, { recursive: true, force: true });
    await rm(partial, { force: true });
  }
  remainingTime(deadline);
  return target;
}

export async function runBackup(
  sqlite: Database.Database,
  options: BackupOptions,
  request: BackupRequest,
): Promise<"created" | "already-created"> {
  if (request.mode === "pre-deploy" && !isOperationId(request.operationId))
    throw new Error("Invalid backup operation ID");
  const now = new Date();
  const deadline = performance.now() + timeoutMs;
  await mkdir(options.directory, { recursive: true, mode: 0o700 });
  const name =
    request.mode === "daily"
      ? `backup-${now.toISOString().slice(0, 10)}.enc`
      : `pre-deploy-${request.operationId.toLowerCase()}.enc`;
  const files = await readdir(options.directory);
  const outcome = files.includes(name) ? "already-created" : "created";
  if (outcome === "created") {
    await writeSnapshot(sqlite, options, name, deadline);
  } else {
    const path = join(options.directory, name);
    // Authenticate the existing snapshot and recover from a prior sync failure.
    await readEncryptedSnapshot(
      path,
      options.key,
      () =>
        new Writable({
          write(_chunk, _encoding, callback) {
            callback();
          },
        }),
      AbortSignal.timeout(remainingTime(deadline)),
    );
    remainingTime(deadline);
    await syncPath(path);
    await syncPath(options.directory);
  }
  for (const file of files) {
    remainingTime(deadline);
    const managedSnapshot =
      /^(backup-\d{4}-\d{2}-\d{2}|migration-\d+-[0-9a-f-]+)\.enc$/.test(file) ||
      (file.startsWith("pre-deploy-") &&
        file.endsWith(".enc") &&
        isOperationId(file.slice("pre-deploy-".length, -4)));
    if (file === name || !managedSnapshot) continue;
    const path = join(options.directory, file);
    if ((await stat(path)).mtimeMs < now.getTime() - retentionMs) {
      remainingTime(deadline);
      await rm(path);
    }
  }
  remainingTime(deadline);
  return outcome;
}

async function readEncryptedSnapshot(
  source: string,
  key: Buffer,
  output: () => Writable,
  signal?: AbortSignal,
) {
  const file = await open(source, "r");
  try {
    const { size } = await file.stat();
    const header = Buffer.alloc(magic.length + ivLength);
    const tag = Buffer.alloc(tagLength);
    if (size <= header.length + tag.length)
      throw new Error("Invalid encrypted backup");
    const headerRead = await file.read(header, 0, header.length, 0);
    const tagRead = await file.read(tag, 0, tag.length, size - tag.length);
    if (
      headerRead.bytesRead !== header.length ||
      tagRead.bytesRead !== tag.length ||
      !header.subarray(0, magic.length).equals(magic)
    )
      throw new Error("Invalid encrypted backup");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      header.subarray(magic.length),
    );
    decipher.setAAD(magic);
    decipher.setAuthTag(tag);
    await pipeline(
      file.createReadStream({
        start: header.length,
        end: size - tag.length - 1,
        autoClose: false,
      }),
      decipher,
      output(),
      { signal },
    );
  } finally {
    await file.close();
  }
}

// The output is published only after AES-GCM authentication succeeds.
// Restoration is an offline operation; never target a database in use.
export async function decryptSnapshot(
  source: string,
  destination: string,
  key: Buffer,
) {
  const partial = join(
    dirname(destination),
    `.${basename(destination)}.${randomUUID()}.partial`,
  );
  try {
    await readEncryptedSnapshot(source, key, () =>
      createWriteStream(partial, { mode: 0o600, flags: "wx" }),
    );
    // Hard-link the authenticated output atomically without replacing any file.
    await link(partial, destination);
  } finally {
    await rm(partial, { force: true });
  }
}
