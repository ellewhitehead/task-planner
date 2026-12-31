import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { writeSnapshot, type BackupOptions } from "./backup.js";
import { Kysely, SqliteDialect, sql, type Generated } from "kysely";
import { Migrator } from "kysely/migration";

interface Schema {
  users: {
    id: Generated<number>;
    email: string;
    subject: string;
    name: string;
  };
  sessions: { token: string; user_id: number; expires: number };
  suggestions: {
    id: Generated<number>;
    name: string;
    repeat_mode: "fixed" | "after_completion" | null;
    repeat_unit: "days" | "weeks" | "months" | null;
    repeat_interval: number | null;
    enabled: Generated<number>;
    version: Generated<number>;
    created_by: number | null;
    updated_by: number | null;
    created_at: string;
    updated_at: string;
  };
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
          "004_task_suggestions": {
            async up(db) {
              await db.schema
                .createTable("suggestions")
                .addColumn("id", "integer", (c) =>
                  c.primaryKey().autoIncrement(),
                )
                .addColumn("name", "text", (c) =>
                  c.notNull().check(sql`length(trim(name)) between 1 and 200`),
                )
                .addColumn("repeat_mode", "text")
                .addColumn("repeat_unit", "text")
                .addColumn("repeat_interval", "integer")
                .addColumn("enabled", "integer", (c) =>
                  c
                    .notNull()
                    .defaultTo(1)
                    .check(sql`enabled in (0, 1)`),
                )
                .addColumn("version", "integer", (c) =>
                  c
                    .notNull()
                    .defaultTo(0)
                    .check(sql`version >= 0`),
                )
                .addColumn("created_by", "integer", (c) =>
                  c.references("users.id"),
                )
                .addColumn("updated_by", "integer", (c) =>
                  c.references("users.id"),
                )
                .addColumn("created_at", "text", (c) => c.notNull())
                .addColumn("updated_at", "text", (c) => c.notNull())
                .addCheckConstraint(
                  "valid_suggestion_recurrence",
                  sql`(repeat_mode is null and repeat_unit is null and repeat_interval is null) or (repeat_mode is not null and repeat_mode in ('fixed', 'after_completion') and repeat_unit is not null and repeat_unit in ('days', 'weeks', 'months') and repeat_interval is not null and repeat_interval between 1 and 365 and typeof(repeat_interval) = 'integer')`,
                )
                .execute();
              const now = new Date().toISOString();
              const entries = [
                {
                  name: "Clean bathroom",
                  repeat_mode: "after_completion",
                  repeat_unit: "weeks",
                  repeat_interval: 1,
                },
                {
                  name: "Vacuum floors",
                  repeat_mode: "after_completion",
                  repeat_unit: "weeks",
                  repeat_interval: 1,
                },
                {
                  name: "Test smoke alarms",
                  repeat_mode: "fixed",
                  repeat_unit: "months",
                  repeat_interval: 1,
                },
                {
                  name: "Check household supplies",
                  repeat_mode: "after_completion",
                  repeat_unit: "weeks",
                  repeat_interval: 1,
                },
                {
                  name: "Review household paperwork",
                  repeat_mode: "fixed",
                  repeat_unit: "months",
                  repeat_interval: 1,
                },
                {
                  name: "Replace worn batteries",
                  repeat_mode: null,
                  repeat_unit: null,
                  repeat_interval: null,
                },
              ];
              await db
                .insertInto("suggestions")
                .values(
                  entries.map((entry) => ({
                    ...entry,
                    created_at: now,
                    updated_at: now,
                  })),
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
