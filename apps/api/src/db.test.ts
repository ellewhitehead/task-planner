import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { sql } from "kysely";
import { openDatabase } from "./db.js";

/** What migrations 001 to 004 produced, with two people who differ only by case. */
const before005 = `
  CREATE TABLE "kysely_migration" ("name" varchar(255) not null primary key, "timestamp" varchar(255) not null);
  INSERT INTO kysely_migration VALUES ('001_initial', '1'), ('002_recurrence', '2'), ('003_task_coordination', '3'), ('004_task_suggestions', '4');
  CREATE TABLE "users" ("id" integer primary key autoincrement, "email" text not null unique, "subject" text not null unique, "name" text not null);
  CREATE TABLE "sessions" ("token" text primary key, "user_id" integer not null references "users" ("id"), "expires" integer not null);
  CREATE TABLE "tasks" ("id" integer primary key autoincrement, "name" text not null, "due_date" text, "created_by" integer not null references "users" ("id"), "updated_by" integer not null references "users" ("id"), "created_at" text not null, "updated_at" text not null, "completed_by" integer references "users" ("id"), "completed_at" text, "completion_date" text, "skipped_at" text, "version" integer default 0 not null, "series_id" text, "previous_id" integer references "tasks" ("id"), "repeat_mode" text, "repeat_unit" text, "repeat_interval" integer, "scheduled_date" text, "anchor_day" integer, "responsible_by" integer references "users" ("id"), "claimed_by" integer references "users" ("id"));
  CREATE UNIQUE INDEX unique_successor on tasks(previous_id);
  CREATE UNIQUE INDEX one_outstanding_occurrence on tasks(series_id) where completed_at is null and skipped_at is null;
  CREATE TABLE "suggestions" ("id" integer primary key autoincrement, "name" text not null, "repeat_mode" text, "repeat_unit" text, "repeat_interval" integer, "enabled" integer default 1 not null, "version" integer default 0 not null, "created_by" integer references "users" ("id"), "updated_by" integer references "users" ("id"), "created_at" text not null, "updated_at" text not null);
  INSERT INTO users VALUES (2, 'Pat@Example.test', 'subject-2', 'Pat'), (3, 'sam@example.test', 'subject-3', 'Sam'), (5, 'pat@example.test', 'subject-5', 'Patricia'), (9, 'gone@example.test', 'subject-9', 'Gone');
  DELETE FROM users WHERE id = 9;
  INSERT INTO sessions VALUES ('synthetic', 2, 1);
  INSERT INTO tasks (id, name, created_by, updated_by, created_at, updated_at, completed_by, responsible_by, claimed_by) VALUES
    (1, 'Unaffected', 2, 3, '1', '1', NULL, 3, 2),
    (2, 'Merged', 5, 5, '1', '1', 5, 5, 5);
  INSERT INTO suggestions (id, name, created_by, updated_by, created_at, updated_at) VALUES (1, 'Merged', 5, 5, '1', '1'), (2, 'Starter', NULL, 3, '1', '1');
`;

async function withFile(run: (file: string) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), "household-db-"));
  try {
    await run(join(folder, "test.sqlite"));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
function edit<T>(file: string, run: (database: Database.Database) => T) {
  const database = new Database(file);
  try {
    return run(database);
  } finally {
    database.close();
  }
}
const schema = (database: Database.Database) =>
  database
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'kysely%' ORDER BY name",
    )
    .all() as { name: string; sql: string }[];

test("moving to Access keeps people, their IDs and everything they did", async () => {
  await withFile(async (file) => {
    const before = edit(file, (database) => {
      database.exec(before005);
      return schema(database);
    });
    // The second time, there is nothing left to migrate.
    for (let attempt = 0; attempt < 2; attempt++) {
      const { db } = await openDatabase(file);
      try {
        assert.deepEqual(await db.selectFrom("users").selectAll().execute(), [
          { id: 2, email: "pat@example.test", name: "Pat" },
          { id: 3, email: "sam@example.test", name: "Sam" },
        ]);
        const people = await db
          .selectFrom("tasks")
          .select([
            "created_by",
            "updated_by",
            "completed_by",
            "responsible_by",
            "claimed_by",
          ])
          .orderBy("id")
          .execute();
        assert.deepEqual(
          people.map((row) => Object.values(row)),
          [
            [2, 3, null, 3, 2],
            [2, 2, 2, 2, 2],
          ],
        );
        assert.deepEqual(
          await db
            .selectFrom("suggestions")
            .select(["created_by", "updated_by"])
            .orderBy("id")
            .execute(),
          [
            { created_by: 2, updated_by: 2 },
            { created_by: null, updated_by: 3 },
            { created_by: null, updated_by: null },
          ],
        );
        const { rows } = await sql<{
          foreign_keys: number;
        }>`pragma foreign_keys`.execute(db);
        assert.equal(rows[0].foreign_keys, 1);
        await assert.rejects(
          db.deleteFrom("users").where("id", "=", 2).execute(),
          /FOREIGN KEY/,
        );
      } finally {
        await db.destroy();
      }
    }
    edit(file, (database) => {
      const after = schema(database);
      const names = (tables: typeof after) => tables.map(({ name }) => name);
      assert.ok(!names(after).includes("sessions"));
      assert.ok(!names(after).includes("users_new"));
      // The rename must not rewrite the references in other tables.
      for (const table of ["tasks", "suggestions"])
        assert.deepEqual(
          after.find(({ name }) => name === table),
          before.find(({ name }) => name === table),
        );
      assert.equal(
        database
          .prepare(
            "SELECT typeof(seq) FROM sqlite_sequence WHERE name = 'users'",
          )
          .pluck()
          .get(),
        "integer",
      );
      // ID 9 belonged to someone who was removed, so isn't used again.
      assert.equal(
        database
          .prepare("INSERT INTO users (email, name) VALUES ('new', 'New')")
          .run().lastInsertRowid,
        10,
      );
    });
  });
});

test("broken references stop the migration and change nothing", async () => {
  await withFile(async (file) => {
    const before = edit(file, (database) => {
      database.exec(before005);
      database.pragma("foreign_keys = OFF");
      database.exec("UPDATE tasks SET claimed_by = 404 WHERE id = 1");
      return schema(database);
    });
    await assert.rejects(openDatabase(file), /broken foreign keys/);
    edit(file, (database) => {
      assert.deepEqual(schema(database), before);
      assert.equal(
        database.prepare("SELECT count(*) FROM users").pluck().get(),
        3,
      );
    });
  });
});

test("a locked database stops startup without leaving a connection open", async () => {
  await withFile(async (file) => {
    await (await openDatabase(file)).db.destroy();
    const holder = new Database(file);
    holder.exec("BEGIN IMMEDIATE");
    await assert.rejects(openDatabase(file, 50), /database is locked/);
    holder.exec("ROLLBACK");
    holder.close();
    // SQLite removes this file when the last connection closes.
    assert.equal(existsSync(`${file}-wal`), false);
  });
});

test("medicine cupboard seed preserves existing custom or hidden suggestions", async () => {
  await withFile(async (file) => {
    edit(file, (database) => {
      database.exec(before005);
      database.exec(
        `INSERT INTO suggestions (name, enabled, version, repeat_mode, repeat_unit, repeat_interval, created_by, updated_by, created_at, updated_at) VALUES ('  CHECK AND SORT MEDICINE CUPBOARD ', 0, 2, 'fixed', 'months', 6, 3, 3, '1', '2')`,
      );
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const { db } = await openDatabase(file);
      try {
        const suggestions = await db
          .selectFrom("suggestions")
          .selectAll()
          .orderBy("id")
          .execute();
        assert.equal(suggestions.length, 3);
        assert.deepEqual(suggestions[2], {
          id: 3,
          name: "  CHECK AND SORT MEDICINE CUPBOARD ",
          enabled: 0,
          version: 2,
          repeat_mode: "fixed",
          repeat_unit: "months",
          repeat_interval: 6,
          created_by: 3,
          updated_by: 3,
          created_at: "1",
          updated_at: "2",
        });
      } finally {
        await db.destroy();
      }
    }
  });
});
