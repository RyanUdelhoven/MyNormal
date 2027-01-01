// Check the mounted file before the application can initialize or seed anything.
import { DatabaseSync } from "node:sqlite";
import { lstatSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isAbsolute, join, resolve } from "node:path";

function verify(path, mode) {
  if (!isAbsolute(path) || !["demo", "existing"].includes(mode)) throw Error();
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat && mode === "demo") return;
  if (!stat?.isFile() || !stat.size || realpathSync(path) !== path) throw Error();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
    const row = db.prepare("SELECT json_extract(metadata,'$.version') AS version, json_type(metadata,'$.metrics') AS metrics FROM journal WHERE id=1").get();
    if (row?.version !== 1 || row.metrics !== "array") throw Error();
    db.prepare("SELECT date, body, id FROM entries LIMIT 0").all();
  } finally {
    db.close();
  }
}

export function checkedDataset(path, mode = process.env.DATASET_MODE ?? process.env.MEASUREMENTS_DATA_MODE ?? "existing") {
  try {
    verify(path, mode);
    return path;
  } catch {
    throw new Error("Cannot open the expected journal. Verify the configured dataset directory.");
  }
}
export function datasetPath() {
  const file = process.env.DB_PATH;
  const dir = process.env.MEASUREMENTS_DATA_DIR;
  if (file && dir && file !== join(dir, "mynormal.sqlite"))
    throw new Error("Conflicting dataset directory and file.");
  return checkedDataset(file ?? (dir && join(dir, "mynormal.sqlite")));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  checkedDataset(process.argv[2]);
