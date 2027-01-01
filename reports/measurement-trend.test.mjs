import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { initial, schedule, factor, due, units } from "../src/model.ts";
import { copyFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cli = new URL("./measurement-trend.mjs", import.meta.url);

test("the shipped command works without the app, parser, or project checkout", t => {
  const file = fixture(t, [[range[0], 5], [range[1], 10]]);
  const dir = join(file, "..");
  for (const name of ["measurement-trend.mjs", "measurement-model.mjs"]) {
    const src = new URL(name, cli);
    if (existsSync(src)) copyFileSync(src, join(dir, name));
  }
  const result = spawnSync(process.execPath, ["--no-warnings", "measurement-trend.mjs", ...args], {
    cwd: dir, encoding: "utf8", env: { DB_PATH: file }
  });
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).observations, 2);
});

test("standalone conversions and schedule match the journal across leap days", async () => {
  const portable = await import("./measurement-model.mjs");
  for (const kind of ["number", "weight", "length", "percentage"]) {
    assert.deepEqual(portable.units(kind), units(kind));
    for (const unit of units(kind)) assert.equal(portable.factor(unit), factor(unit));
  }
  for (const frequency of ["daily", "weekly", "monthly", "intervalWeeks"]) {
    const sc = { ...schedule(), frequency, weekday: 4, days: [31], anchor: "2024-03-14" };
    for (const d of ["2024-02-29", "2024-03-01", "2024-03-07", "2024-03-14", "2024-03-31"])
      assert.equal(portable.due(sc, d), due(sc, d));
  }
});
const range = ["2024-04-01", "2024-04-03"];
const args = ["Length", ...range, "--allow-read"];
const length = { id: "m.1", title: "Length", kind: "length", schedule: schedule(true) };

function fixture(t, entries = [], metrics = [length], wal = false) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "measurement-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "journal.sqlite");
  const db = new DatabaseSync(path);
  if (wal) db.exec("PRAGMA journal_mode=WAL");
  db.exec("CREATE TABLE journal(id INTEGER PRIMARY KEY, revision INTEGER, metadata TEXT); CREATE TABLE entries(date TEXT PRIMARY KEY, id TEXT, body TEXT)");
  const { entries: ignored, ...state } = initial();
  db.prepare("INSERT INTO journal VALUES (1, 7, ?)").run(JSON.stringify({ ...state, metrics }));
  for (const [date, value, demo = false] of entries) {
    const entry = { date, id: date, values: { "m.1": value, other: 937 }, demo, note: "private-fixture" };
    db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(date, date, JSON.stringify(entry));
  }
  db.close();
  return path;
}

function invoke(path, argv = args, code = 0, stdin = false) {
  const script = stdin ? ["--input-type=module", "-"] : [fileURLToPath(cli)];
  const result = spawnSync(process.execPath, ["--no-warnings", ...script, ...argv], {
    env: { DB_PATH: path, NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE },
    input: stdin ? readFileSync(cli) : undefined, encoding: "utf8",
  });
  assert.equal(result.stderr, "");
  assert.equal(result.status, code);
  assert.ok(!result.stdout.includes(path) && !result.stdout.includes("private-fixture"));
  return JSON.parse(result.stdout);
}

test("one metric, inclusive endpoints, unit conversion, no raw entries or writes", t => {
  const file = fixture(t, [
    ["2024-03-31", 222], [range[0], 10 * factor("in")],
    ["2024-04-02", 8 * factor("in")], [range[1], 7 * factor("in")], ["2024-04-04", 11],
  ]);
  const before = readFileSync(file);
  assert.deepEqual(invoke(file), {
    status: "measured", coverage: "complete", period: { start: range[0], end: range[1] },
    unit: "in", observations: 3, change: -3, latestObservedOn: range[1],
  });
  assert.deepEqual(invoke(file, [...args, "--check"], 0, true), { status: "ok" });
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(readdirSync(join(file, "..")), ["journal.sqlite"]);
});

test("no permission or invalid period stops before opening a source", () => {
  const missing = "/does-not-exist/fictional.sqlite";
  assert.deepEqual(invoke(missing, args.slice(0, 3), 2), { status: "denied" });
  for (const days of [["2024-02-30", range[1]], range.toReversed(), ["2023-01-01", "2024-01-02"]]) {
    assert.deepEqual(invoke(missing, ["Length", ...days, "--allow-read"], 2), { status: "invalid" });
  }
  assert.deepEqual(invoke(missing, [...args, "--sql"], 2), { status: "invalid" });
  assert.deepEqual(invoke(missing, [...args, "--check"], 1), { status: "unavailable" });
});

test("missing values and demo entries never count as zero or fill a gap", t => {
  const file = fixture(t, [[range[0], 5, true], [range[1], undefined]]);
  const result = invoke(file);
  assert.equal(result.status, "missing");
  assert.equal(result.observations, 0);
  assert.equal(result.latestObservedOn, null);
  assert.equal(result.change, null);
  assert.deepEqual(invoke(file, [...args, "--check"]), { status: "ok" });
  const absent = invoke(file, ["Other", ...args.slice(1)]);
  assert.equal(absent.unit, null);
  assert.equal(absent.coverage, "unknown");
  assert.equal(absent.status, "missing");
});

test("two unchanged measurements are a measured zero even with a scheduled gap", t => {
  const file = fixture(t, [[range[0], 0], [range[1], 0]], [{ ...length, kind: "number" }], true);
  const result = invoke(file);
  assert.equal(result.status, "measured");
  assert.equal(result.coverage, "partial");
  assert.equal(result.change, 0);
  assert.equal(result.unit, "number");
  assert.deepEqual(invoke(file, [...args, "--check"]), { status: "ok" });
});

test("one observation cannot give a trend, unresolved schedules stay unknown", t => {
  const file = fixture(t, [[range[0], 55]], [{ ...length, schedule: null }]);
  const result = invoke(file);
  assert.equal(result.status, "insufficient");
  assert.equal(result.coverage, "unknown");
  assert.equal(result.observations, 1);
  assert.equal(result.change, null);
});

test("refuse writable WAL sidecars and read a closed database without recreating them", t => {
  const path = fixture(t, [[range[0], 75], [range[1], 75]], [length], true);
  const writer = new DatabaseSync(path);
  try {
    writer.exec("UPDATE journal SET revision=revision+1");
    const shm = readFileSync(path + "-shm");
    assert.deepEqual(invoke(path, [...args, "--check"], 1), { status: "unavailable" });
    assert.deepEqual(readFileSync(path + "-shm"), shm);
    // A permission denial is not evidence of a read-only filesystem.
    const files = [path, path + "-wal", path + "-shm"];
    const folder = join(path, "..");
    try {
      files.forEach(file => chmodSync(file, 0o400));
      chmodSync(folder, 0o500);
      assert.deepEqual(invoke(path, [...args, "--check"], 1), { status: "unavailable" });
    } finally {
      chmodSync(folder, 0o700);
      files.forEach(file => chmodSync(file, 0o600));
    }
  } finally {
    writer.close();
  }
  const files = readdirSync(join(path, ".."));
  assert.equal(invoke(path).change, 0);
  assert.deepEqual(readdirSync(join(path, "..")), files);
});

test("duplicates and invalid values fail closed", t => {
  const duplicate = fixture(t, [], [length, { ...length, id: "two", title: "LENGTH" }]);
  assert.deepEqual(invoke(duplicate, args, 1), { status: "ambiguous" });
  const broken = fixture(t, [[range[0], "private-fixture"]]);
  assert.deepEqual(invoke(broken, [...args, "--check"], 1), { status: "unavailable" });
});

test("check mode verifies the journal before accepting a missing measurement", t => {
  const path = fixture(t);
  const update = sql => {
    const db = new DatabaseSync(path);
    db.exec(sql);
    db.close();
  };
  update("UPDATE journal SET metadata = '{\"version\":1,\"metrics\":{}}'");
  assert.deepEqual(invoke(path, [...args, "--check"], 1), { status: "unavailable" });
  update("DELETE FROM journal");
  assert.deepEqual(invoke(path, [...args, "--check"], 1), { status: "unavailable" });
});

test("Unicode titles follow app matching and percentage changes use points", t => {
  const file = fixture(t, [[range[0], 5], [range[1], 8]],
    [{ ...length, title: "Élan", kind: "percentage" }]);
  const result = invoke(file, ["élan", ...args.slice(1)]);
  assert.equal(result.change, 3);
  assert.equal(result.unit, "percentage points");
});
