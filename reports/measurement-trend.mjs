import { DatabaseSync } from "node:sqlite";
import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const day = 86400000;
const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith("0000") &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

// SQLite can update the shared-memory file even with readOnly enabled.
// Use the WAL only on a read-only mount. Never ignore an existing sidecar.
function withReader(path, report) {
  const regular = p => isAbsolute(p) && realpathSync(p) === p && statSync(p).isFile();
  const present = suffix => lstatSync(path + suffix, { throwIfNoEntry: false }) !== undefined;
  const stamp = () => {
    const s = statSync(path, { bigint: true });
    return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("/");
  };
  if (!regular(path) || present("-journal")) throw Error();
  const before = stamp();
  const wal = present("-wal") || present("-shm");
  let source = path;
  if (wal) {
    if (!regular(path + "-wal") || !regular(path + "-shm")) throw Error();
    for (const target of [dirname(path), path, path + "-wal", path + "-shm"]) {
      try {
        accessSync(target, constants.W_OK);
      } catch (error) {
        if (error.code === "EROFS") continue;
        throw error;
      }
      throw Error();
    }
  } else {
    // A cleanly closed WAL database has no sidecars. An ordinary open could
    // create them. Reject a racing writer instead of trusting a stale result.
    source = pathToFileURL(path).href + "?mode=ro&immutable=1";
  }
  const db = new DatabaseSync(source, { readOnly: true, timeout: 2000 });
  try {
    const result = report(db);
    if (!wal && (stamp() !== before || present("-wal") || present("-shm") || present("-journal")))
      throw Error();
    return result;
  } finally {
    db.close();
  }
}

// Select one metric and its unit preference. Never materialize journal metadata,
// notes, goals or other measurements in the report process.
const metricQuery = `
  SELECT json_extract(m.value,'$.id') AS id, json_extract(m.value,'$.kind') AS kind,
         json_extract(m.value,'$.schedule') AS schedule,
         CASE json_extract(m.value,'$.kind')
           WHEN 'weight' THEN json_extract(j.metadata,'$.settings.weight')
           WHEN 'length' THEN json_extract(j.metadata,'$.settings.length')
           WHEN 'percentage' THEN '%' WHEN 'number' THEN 'number'
         END AS unit
  FROM journal j, json_each(j.metadata,'$.metrics') m
  WHERE j.id=1 AND report_title(json_extract(m.value,'$.title')) = ?
  LIMIT 2`;

const samplesQuery = `
  SELECT e.date AS day, v.value AS measurement, v.type AS type
  FROM entries e, json_each(e.body, '$.values') v
  WHERE e.date BETWEEN ? AND ? AND v.key = ?
    AND coalesce(json_extract(e.body, '$.demo'), 0) = 0
  ORDER BY e.date LIMIT 367`;

function coverage(model, metric, seen, start, end) {
  // Only the current schedule survives edits. Never reconstruct an old one.
  try {
    const schedule = JSON.parse(metric.schedule);
    if (!model.validSchedule(schedule)) return "unknown";
    if (schedule.frequency === "intervalWeeks" && !validDate(schedule.anchor)) return "unknown";
    let expected = 0;
    for (let time = Date.parse(start); time <= Date.parse(end); time += day) {
      const date = new Date(time).toISOString().slice(0, 10);
      if (!model.due(schedule, date)) continue;
      expected++;
      if (!seen.has(date)) return "partial";
    }
    return expected ? "complete" : "unknown";
  } catch {
    return "unknown";
  }
}

function trend(db, model, title, start, end) {
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
  const header = db.prepare(`SELECT json_extract(metadata,'$.version') AS version,
    json_type(metadata,'$.metrics') AS metrics FROM journal WHERE id=1`).get();
  if (header?.version !== 1 || header.metrics !== "array") throw Error();
  db.function("report_title", { directOnly: true }, value => value.toLowerCase());
  const samplesStatement = db.prepare(samplesQuery);
  const matches = db.prepare(metricQuery).all(title.toLowerCase());
  const result = { status: "missing", period: { start, end }, coverage: "unknown",
    observations: 0, unit: null, change: null, latestObservedOn: null };
  if (!matches.length) return result;
  if (matches.length !== 1) return { status: "ambiguous" };
  const metric = matches[0];
  if (!metric.id || typeof metric.id !== "string" || metric.id === "army-whtr" ||
      !metric.unit || !model.units(metric.kind).includes(metric.unit)) throw Error();
  const samples = samplesStatement.all(start, end, metric.id);
  const seen = new Set();
  for (const row of samples) {
    const v = row.measurement;
    if (!validDate(row.day) || seen.has(row.day) || !["integer", "real"].includes(row.type) ||
        !Number.isFinite(v) || v < 0 || (metric.kind === "percentage" && v > 100) ||
        (["weight", "length"].includes(metric.kind) && v === 0)) throw Error();
    seen.add(row.day);
  }
  result.unit = metric.unit === "%" ? "percentage points" : metric.unit;
  result.observations = samples.length;
  result.latestObservedOn = samples.at(-1)?.day ?? null;
  result.coverage = coverage(model, metric, seen, start, end);
  if (samples.length === 1) result.status = "insufficient";
  if (samples.length >= 2) {
    const difference = samples.at(-1).measurement - samples[0].measurement;
    const change = difference / model.factor(metric.unit);
    if (!Number.isFinite(change)) throw Error();
    result.change = Number(change.toPrecision(12));
    result.status = "measured";
  }
  return result;
}

async function main(args) {
  const [title, start, end, consent, check] = args;
  if (!args.includes("--allow-read")) return [2, { status: "denied" }];
  if (consent !== "--allow-read" || args.length > 5 || (args.length === 5 && check !== "--check") ||
      !title?.trim() || title.length > 128 || title.startsWith("--") ||
      !validDate(start) || !validDate(end) || start > end || Date.parse(end) - Date.parse(start) >= 366 * day)
    return [2, { status: "invalid" }];
  try {
    const model = await import(process.argv[1] === "-" ? "./reports/measurement-model.mjs" : "./measurement-model.mjs");
    const result = withReader(process.env.DB_PATH, db => trend(db, model, title, start, end));
    if (result.status === "ambiguous") return [1, check ? { status: "unavailable" } : result];
    return [0, check ? { status: "ok" } : result];
  } catch {
    return [1, { status: "unavailable" }];
  }
}

const [code, result] = await main(process.argv.slice(2));
console.log(JSON.stringify(result));
process.exitCode = code;
