# Measurement trend

Ask “How did this measurement change over the selected dates?” The command selects one stored metric and computes the last observed value minus the first. It returns no individual readings, other measurements, notes or journal export. It never starts the server or calls migrations.

## Verify and run

This report needs Node 24 and an existing version 1 journal. Confirm the installation, purpose, allowed fields, and inclusive ISO dates first. Limit requests to 366 days. Set up a read-only mount of the selected file and any current WAL and shared memory files. Never remove sidecars to make a report work. The command runs without the app, server, or provider credentials.

Set `DB_PATH` to the canonical absolute path of the selected database inside the reader. Keep `measurement-model.mjs` beside the command.

```sh
node --no-warnings reports/measurement-trend.mjs "$METRIC" "$START" "$END" --allow-read --check
```

The flag records prior authorization. A check returns status only and can succeed on empty data. Omit `--check` only for an authorized aggregate. A missing or invalid source is unavailable. Never switch to another copy.

## Interpret the result

Two equal observations yield a measured change of zero. One observation gives `insufficient`. Missing measurements give `missing`. Both return a null change. The report includes units, observation count and latest observed date. Percentage changes use percentage points. A title must identify a single metric. Derived ratios are outside this report.

Coverage compares dates to the current schedule only. A gap gives `partial`. No scheduled days or an unusable schedule give `unknown`. A complete match cannot establish past schedules. The command skips entries currently marked as demo. A merged entry can lose that marker, so the report cannot verify the origin of every value. No clinical conclusion follows from this calculation. Denied, invalid, ambiguous and unavailable requests exit nonzero without a trend.

Run `node --test reports/measurement-trend.test.mjs` for disposable fictional journals and privacy checks.
