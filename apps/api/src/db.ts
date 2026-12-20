import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { writeSnapshot, type BackupOptions } from "./backup.js";
import { Kysely, Migrator, SqliteDialect, sql, type Generated } from "kysely";

interface Schema {
  users: {
    id: Generated<number>;
    email: string;
    subject: string;
    name: string;
  };
  sessions: { token: string; user_id: number; expires: number };
  tasks: {
    id: Generated<number>;
    name: string;
    due_date: string | null;
    created_by: number;
    updated_by: number;
    created_at: string;
    updated_at: string;
    completed_by: number | null;
    completed_at: string | null;
    completion_date: string | null;
    skipped_at: string | null;
    version: Generated<number>;
    series_id: string | null;
    previous_id: number | null;
    repeat_mode: "fixed" | "after_completion" | null;
    repeat_unit: "days" | "weeks" | "months" | null;
    repeat_interval: number | null;
    scheduled_date: string | null;
    anchor_day: number | null;
    responsible_by: number | null;
    claimed_by: number | null;
  };
}

export async function openDatabase(filename: string, backup?: BackupOptions) {
  const alreadyExists = filename !== ":memory:" && existsSync(filename);
  const sqlite = new Database(filename);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = new Kysely<Schema>({
    dialect: new SqliteDialect({ database: sqlite }),
  });
  const migrator = new Migrator({
    db,
    provider: {
      async getMigrations() {
        return {
          "001_initial": {
            async up(db) {
              await db.schema
                .createTable("users")
                .addColumn("id", "integer", (c) =>
                  c.primaryKey().autoIncrement(),
                )
                .addColumn("email", "text", (c) => c.notNull().unique())
                .addColumn("subject", "text", (c) => c.notNull().unique())
                .addColumn("name", "text", (c) => c.notNull())
                .execute();
              await db.schema
                .createTable("sessions")
                .addColumn("token", "text", (c) => c.primaryKey())
                .addColumn("user_id", "integer", (c) =>
                  c.notNull().references("users.id"),
                )
                .addColumn("expires", "integer", (c) => c.notNull())
                .execute();
              await db.schema
                .createTable("tasks")
                .addColumn("id", "integer", (c) =>
                  c.primaryKey().autoIncrement(),
                )
                .addColumn("name", "text", (c) => c.notNull())
                .addColumn("due_date", "text")
                .addColumn("created_by", "integer", (c) =>
                  c.notNull().references("users.id"),
                )
                .addColumn("updated_by", "integer", (c) =>
                  c.notNull().references("users.id"),
                )
                .addColumn("created_at", "text", (c) => c.notNull())
                .addColumn("updated_at", "text", (c) => c.notNull())
                .addColumn("completed_by", "integer", (c) =>
                  c.references("users.id"),
                )
                .addColumn("completed_at", "text")
                .execute();
            },
          },
          "002_recurrence": {
            async up(db) {
              await db.schema
                .alterTable("tasks")
                .addColumn("completion_date", "text")
                .execute();
              await db.schema
                .alterTable("tasks")
                .addColumn("skipped_at", "text")
                .execute();
              await db.schema
                .alterTable("tasks")
                .addColumn("version", "integer", (c) =>
                  c.notNull().defaultTo(0),
                )
                .execute();
              await db.schema
                .alterTable("tasks")
                .addColumn("series_id", "text")
                .execute();
              await db.schema
                .alterTable("tasks")
                .addColumn("previous_id", "integer", (c) =>
                  c.references("tasks.id"),
                )
                .execute();
              await db.schema
                .alterTable("tasks")
                .addColumn("repeat_mode", "text")
                .execute();
              await db.schema
                .alterTable("tasks")
                .addColumn("repeat_unit", "text")
                .execute();
              await db.schema
                .alterTable("tasks")
                .addColumn("repeat_interval", "integer")
                .execute();
              await db.schema
                .alterTable("tasks")
                .addColumn("scheduled_date", "text")
                .execute();
              await db.schema
                .alterTable("tasks")
                .addColumn("anchor_day", "integer")
                .execute();
              await sql`update tasks set completion_date = substr(completed_at, 1, 10) where completed_at is not null`.execute(
                db,
              );
              await sql`create unique index unique_successor on tasks(previous_id)`.execute(
                db,
              );
              await sql`create unique index one_outstanding_occurrence on tasks(series_id) where completed_at is null and skipped_at is null`.execute(
                db,
              );
            },
          },
          "003_task_coordination": {
            async up(db) {
              await db.schema
                .alterTable("tasks")
                .addColumn("responsible_by", "integer", (c) =>
                  c.references("users.id"),
                )
                .execute();
              await db.schema
                .alterTable("tasks")
                .addColumn("claimed_by", "integer", (c) =>
                  c.references("users.id"),
                )
                .execute();
            },
          },
        };
      },
    },
  });
  try {
    if (
      alreadyExists &&
      backup &&
      (await migrator.getMigrations()).some(
        (migration) => !migration.executedAt,
      )
    )
      await writeSnapshot(
        sqlite,
        backup,
        `migration-${Date.now()}-${randomUUID()}.enc`,
      );
    const result = await migrator.migrateToLatest();
    if (result.error) throw result.error;
    return { db, sqlite };
  } catch (error) {
    await db.destroy();
    throw error;
  }
}
export type AppDatabase = Awaited<ReturnType<typeof openDatabase>>["db"];
