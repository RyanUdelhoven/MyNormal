import { describe, it, expect } from "vitest";
import * as M from "../src/model";
import { chartData } from "../src/trends";
describe("measurement storage", () => {
  it("quantizes imperial increments and converts without drift", () => {
    expect(M.canonical(206.14, "lb") / M.factor("lb")).toBeCloseTo(206.1);
    expect(M.canonical(38.4, "in") / 2.54).toBeCloseTo(38.375);
    const v = M.canonical(100, "kg");
    expect(M.canonical(v / M.factor("lb"), "lb")).toBeCloseTo(v);
    expect(() => M.parseValue("NaN", "lb")).toThrow();
    expect(() => M.parseValue("-1", "in")).toThrow();
    expect(() => M.parseValue("101", "%")).toThrow();
  });
  it("merges complementary daily data and flags conflicting measurements", () => {
    const a = {
      id: "a",
      date: "2026-11-01",
      values: { weight: 90 },
    };
    const b = { id: "b", date: a.date, values: { gut: 98 } };
    expect(M.conflicts(a, b)).toBe(false);
    expect(M.mergeEntry(a, b).values).toEqual({ weight: 90, gut: 98 });
    expect(M.conflicts(a, { ...b, values: { weight: 91 } })).toBe(true);
  });
});
describe("CSV", () => {
  it("round trips sparse measurements, Unicode names, and canonical precision", () => {
    const s = M.initial();
    s.metrics.push({
      id: "gut",
      title: "腹囲",
      kind: "length",
      schedule: M.schedule(),
    });
    s.entries = [
      {
        id: "1",
        date: "2026-11-01",
        values: {
          weight: M.canonical(206.1, "lb"),
          gut: M.canonical(38.375, "in"),
        },
      },
      {
        id: "2",
        date: "2026-11-02",
        values: { gut: M.canonical(38.5, "in") },
      },
    ];
    for (const metric of [false, true]) {
      if (metric) {
        s.settings.weight = "kg";
        s.settings.length = "cm";
      }
      const imported = M.importCSV(s, M.exportCSV(s));
      expect(imported.entries[0].values).toEqual(s.entries[0].values);
      expect(imported.entries[0]).not.toHaveProperty("note");
      expect(imported.entries[1].values.weight).toBeUndefined();
    }
  });
  it("validates whole files and ignores empty new columns", () => {
    const s = M.initial();
    expect(() =>
      M.importCSV(s, "Date,Gut (in)\n2026-11-01,38\n2026-11-02,no"),
    ).toThrow();
    expect(s.metrics.length).toBe(1);
    expect(
      M.importCSV(s, "Date,Weight (lb),Gut (in)\n2026-11-01,200,").metrics
        .length,
    ).toBe(1);
    expect(() => M.importCSV(s, "Date,Weight (lb)\n2026-02-30,200")).toThrow();
    expect(() => M.importCSV(s, "Date,Unknown\n2026-11-01,2")).toThrow();
  });
  it("supports Weight Gurus units and BOM", () => {
    const s = M.initial();
    const imported = M.importCSV(s, "\uFEFFDate,Weight,Units\n11/1/2026,90,kg");
    expect(imported.entries[0].date).toBe("2026-11-01");
    expect(imported.entries[0].values[imported.metrics[0].id]).toBeCloseTo(
      M.canonical(90, "kg"),
    );
  });
});
describe("calendar schedules", () => {
  it("clamps and deduplicates short-month reporting days", () => {
    const s = {
      ...M.schedule(),
      frequency: "monthly" as const,
      days: [1, 30, 31],
    };
    expect(M.due(s, "2026-02-28")).toBe(true);
    expect(M.due(s, "2026-02-27")).toBe(false);
    expect(M.latestDue(s, "2026-03-15")).toBe("2026-03-01");
  });
  it("anchors interval weeks on both sides of reference date", () => {
    const s = {
      ...M.schedule(),
      frequency: "intervalWeeks" as const,
      interval: 2,
      anchor: "2026-11-08",
    };
    expect(M.due(s, "2026-10-25")).toBe(true);
    expect(M.due(s, "2026-11-01")).toBe(false);
    expect(M.due(s, "2026-11-22")).toBe(true);
  });
});
describe("trends", () => {
  it("retains missing weekly slots and averages observed values", () => {
    const s = M.initial();
    s.entries = [
      { id: "1", date: "2026-11-01", values: { weight: 90 } },
      { id: "2", date: "2026-10-18", values: { weight: 96 } },
    ];
    const { points } = chartData(
      s,
      s.metrics[0],
      "Previous weekdays",
      3,
      0,
      "2026-11-01",
    );
    expect(points.length).toBe(3);
    expect(points[1].actual).toBeUndefined();
    expect(points[0].average).toBe(93);
  });
  it("excludes current week from historical baseline and today from deviation", () => {
    const s = M.initial();
    s.entries = [
      { id: "1", date: "2026-11-01", values: { weight: 100 } },
      { id: "2", date: "2026-10-25", values: { weight: 90 } },
      { id: "3", date: "2026-10-18", values: { weight: 94 } },
    ];
    const r = chartData(s, s.metrics[0], "Week flow", 3, 0, "2026-11-01");
    expect(r.points.at(-1)?.average).toBe(92);
    expect(r.points.at(-1)?.deviation).toBe(2);
    expect(r.actualSD).toBeUndefined();
    expect(r.historyMean).toBe(92);
  });
  it("uses only completed months with more than half coverage for year deviations", () => {
    const s = M.initial();
    s.entries = Array.from({ length: 16 }, (_, i) => ({
      id: String(i),
      date: `2026-10-${String(i + 1).padStart(2, "0")}`,
      values: { weight: 90 + i },
    }));
    s.entries.push({
      id: "now",
      date: "2026-11-01",
      values: { weight: 200 },
    });
    const r = chartData(s, s.metrics[0], "Year flow", 2, 0, "2026-11-08");
    expect(r.points.at(-2)?.deviation).toBeDefined();
    expect(r.points.at(-1)?.deviation).toBeUndefined();
    expect(r.actualMean).toBeCloseTo(
      s.entries.reduce((a, e) => a + e.values.weight, 0) / 17,
    );
  });
});
it("refreshes synthetic history without overriding real entries", () => {
  const s = M.initial();
  s.entries = [{ id: "real", date: "2026-11-01", values: { weight: 99 } }];
  const d = M.demo(s);
  expect(d.entries.find((e) => e.date === "2026-11-01")?.values.weight).toBe(
    99,
  );
  expect(new Set(d.entries.map((e) => e.date)).size).toBe(d.entries.length);
  expect(M.demo(d).entries.length).toBe(d.entries.length);
});
it("rejects invalid backup values", () => {
  const s = M.initial();
  expect(M.validateState(s)).toEqual(s);
  s.entries = [{ id: "x", date: "2026-11-01", values: { weight: NaN } }];
  expect(() => M.validateState(s)).toThrow();
});

it("captures a first goal baseline and retains it after later changes", () => {
  const s = M.initial();
  s.goals = [
    { metricId: "weight", created: "2026-01-01", target: 80, deadline: "" },
  ];
  s.entries = [{ id: "a", date: "2026-01-02", values: { weight: 90 } }];
  const captured = M.captureGoalStarts(s);
  expect(captured.goals[0].start).toBe(90);
  captured.entries = [];
  expect(M.captureGoalStarts(captured).goals[0].start).toBe(90);
});
it("limits typed decimals without changing invalid input into a different measurement", () => {
  expect(M.limitInput("12.345", "lb")).toBe("12.3");
  expect(M.limitInput("-12", "lb", "10")).toBe("10");
  expect(() => M.parseValue("0x10", "lb")).toThrow();
  expect(() => M.parseValue("1e308", "lb")).toThrow();
});

it("generates the requested complete irregular demo history", () => {
  const s = M.demo(M.initial(), true),
    entries = [...s.entries].sort((a, b) => a.date.localeCompare(b.date));
  const weight = s.metrics.find((m) => m.title === "Weight")!,
    gut = s.metrics.find((m) => m.title === "Gut")!;
  expect(entries).toHaveLength(2504);
  expect(entries[0].date).toBe("2020-01-01");
  expect(entries.at(-1)!.date).toBe("2026-11-08");
  expect(new Set(entries.map((e) => e.date)).size).toBe(2504);
  const pounds = (e: M.Entry) => e.values[weight.id] / M.factor("lb");
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (i) expect(e.date).toBe(M.addDays(entries[i - 1].date, 1));
    expect(pounds(e) * 10).toBeCloseTo(Math.round(pounds(e) * 10), 8);
    expect(e.values[gut.id] !== undefined).toBe(M.date(e.date).getDay() === 0);
    if (e.values[gut.id] !== undefined)
      expect((e.values[gut.id] / 2.54) * 8).toBeCloseTo(
        Math.round((e.values[gut.id] / 2.54) * 8),
        8,
      );
  }
  const sundays = entries.filter((e) => e.values[gut.id] !== undefined);
  expect(sundays).toHaveLength(358);
  expect(sundays[0].values[gut.id] / 2.54).toBe(34);
  expect(sundays.at(-1)!.values[gut.id] / 2.54).toBe(39);
  const yearly = Array.from({ length: 7 }, (_, i) =>
    M.mean(
      entries.filter((e) => e.date.startsWith(String(2020 + i))).map(pounds),
    )!,
  );
  for (let i = 1; i < yearly.length; i++)
    expect(yearly[i] > yearly[i - 1]).toBe(i !== 4);
  const loss = entries.filter((e) => e.date.startsWith("2024"));
  expect(pounds(loss[0]) - pounds(loss.at(-1)!)).toBeCloseTo(15, 0);
  const byDay = new Map(entries.map((e) => [e.date, e]));
  const drops = sundays.flatMap((e) => {
    const friday = byDay.get(M.addDays(e.date, 5));
    return friday ? [pounds(e) - pounds(friday)] : [];
  });
  expect(M.mean(drops)!).toBeGreaterThan(3.5);
  expect(M.mean(drops)!).toBeLessThan(4.5);
  const blankCSV = M.exportCSV(s)
    .split("\r\n")
    .filter((line) => line.startsWith("2020-01-01,"))[0];
  expect(blankCSV.endsWith(",")).toBe(true);
});

it("Days YoY interprets its range as whole weeks with matching prior-year dates", () => {
  const s = M.initial();
  s.entries = [
    { id: "now", date: "2026-11-02", values: { weight: 90 } },
    { id: "previous", date: "2025-11-02", values: { weight: 85 } },
    { id: "older", date: "2024-11-02", values: { weight: 80 } },
  ];
  const result = chartData(s, s.metrics[0], "Days YoY", 1, 0, "2026-11-08");
  const one = result.points;
  expect(result.actualMean).toBe(90);
  expect(result.historyMean).toBe(82.5);
  expect(result.historySD).toBe(2.5);
  expect(one).toHaveLength(7);
  expect(one[0]).toMatchObject({
    date: "2026-11-02",
    actual: 90,
    previous: 85,
    older: 80,
    average: 82.5,
    deviation: 2.5,
    low: 80,
    high: 85,
  });
  expect(one[1].average).toBeUndefined();
  expect(one[1].low).toBeUndefined();
  expect(one.at(-1)?.date).toBe("2026-11-08");
  const two = chartData(s, s.metrics[0], "Days YoY", 2, 0, "2026-11-08").points;
  expect(two).toHaveLength(14);
  expect(two[0].date).toBe("2026-10-26");
});

it("discards retired notes from old CSV imports and backups", () => {
  const state = M.initial();
  const imported = M.importCSV(
    state,
    'Date,Weight (lb),Notes\n2026-11-08,200,"Old note, with punctuation"',
  );
  expect(imported.entries[0]).not.toHaveProperty("note");
  const restored = M.validateState({
    ...state,
    entries: [{ ...imported.entries[0], note: "Legacy note" }],
  });
  expect(restored.entries[0]).not.toHaveProperty("note");
  expect(M.exportCSV(restored).split("\r\n")[0]).toBe("Date,Weight (lb)");
  expect(M.exportCSV(restored)).not.toContain("Legacy note");
});

it("tracks strict above/below streaks, sparse dates, resets, future exclusion, and duration", () => {
  const s = M.initial();
  s.entries = [
    { id: "1", date: "2026-10-01", values: { weight: 100 } },
    { id: "2", date: "2026-10-08", values: { weight: 99 } },
    { id: "3", date: "2026-10-15", values: { weight: 101 } },
    { id: "4", date: "2026-10-22", values: { weight: 102 } },
    { id: "5", date: "2026-12-01", values: { weight: 90 } },
  ];
  const g: M.Goal = {
    metricId: "weight",
    target: 100,
    direction: "above",
    duration: 1,
    durationUnit: "weeks",
    created: "2026-01-01",
    deadline: "",
  };
  expect(M.goalStreak(s, g, "2026-11-08")).toMatchObject({
    days: 8,
    since: "2026-10-15",
    achieved: true,
  });
  expect(M.goalStreak(s, { ...g, direction: "below" }, "2026-11-08").days).toBe(
    0,
  );
  expect(M.goalStreak(s, { ...g, direction: "below" }, "2026-10-01").days).toBe(
    0,
  );
  expect(M.goalStreak(s, { ...g, direction: "below" }, "2026-10-08").days).toBe(
    1,
  );
  expect(M.goalStreak(s, { ...g, duration: 2 }, "2026-11-08").achieved).toBe(
    false,
  );
  expect(M.goalDirection({ ...g, direction: undefined, start: 90 })).toBe(
    "above",
  );
});

it("Days YoY shows prior years ahead of today without future measurements", () => {
  const s = M.initial();
  s.ranges.ahead = 2;
  s.entries = [
    { id: "future", date: "2026-12-02", values: { weight: 100 } },
    { id: "previous", date: "2025-12-02", values: { weight: 85 } },
    { id: "older", date: "2024-12-02", values: { weight: 80 } },
  ];
  const points = chartData(
    s,
    s.metrics[0],
    "Days YoY",
    1,
    0,
    "2026-11-18",
  ).points;
  expect(points).toHaveLength(21);
  expect(points.at(-1)).toMatchObject({
    date: "2026-12-02",
    actual: undefined,
    previous: 85,
    older: 80,
    average: 82.5,
    low: 80,
    high: 85,
  });
  expect(
    points
      .filter((p) => p.date > "2026-11-18")
      .every((p) => p.actual === undefined),
  ).toBe(true);
  const rollover = chartData(
    s,
    s.metrics[0],
    "Days YoY",
    1,
    0,
    "2026-12-28",
  ).points;
  expect(rollover.at(-1)?.date).toBe("2027-01-11");
});

it("restores old range settings and validates weeks ahead independently", () => {
  const legacy = M.initial();
  delete (legacy.ranges as Partial<M.State["ranges"]>).ahead;
  expect(M.validateState(legacy).ranges.ahead).toBe(0);
  for (const ahead of [0, 2, 520]) {
    expect(
      M.validateState({ ...legacy, ranges: { ...legacy.ranges, ahead } }).ranges
        .ahead,
    ).toBe(ahead);
  }
  for (const ahead of [-1, 1.5, 521]) {
    expect(() =>
      M.validateState({ ...legacy, ranges: { ...legacy.ranges, ahead } }),
    ).toThrow();
  }
});

it("Week flow years matches November 17–23 across only the selected prior years", () => {
  const s = M.initial();
  for (const year of [2023, 2024, 2025, 2026]) {
    for (let day = 16; day <= 24; day++) {
      s.entries.push({
        id: `${year}-${day}`,
        date: `${year}-11-${day}`,
        values: { weight: year === 2024 ? 80 : year === 2025 ? 100 : 200 },
      });
    }
  }
  const result = chartData(
    s,
    s.metrics[0],
    "Week flow",
    2,
    0,
    "2026-11-23",
    0,
    "years",
  );
  expect(result.points.map((p) => p.date)).toEqual(
    Array.from({ length: 7 }, (_, i) => `2026-11-${17 + i}`),
  );
  expect(result.historyMean).toBe(90);
  expect(result.historySD).toBe(
    M.sd(Array.from({ length: 7 }, () => [80, 100]).flat()),
  );
  for (const point of result.points) {
    expect(point.average).toBe(90);
    expect(point.deviation).toBe(M.sd([80, 100]));
    expect(point.low).toBe(90 - M.sd([80, 100])!);
    expect(point.high).toBe(90 + M.sd([80, 100])!);
  }
  const weeks = chartData(s, s.metrics[0], "Week flow", 2, 0, "2026-11-23");
  expect(weeks.points.at(-1)?.average).toBe(200);
});

it("Week flow years skips nonexistent leap dates and matches dates across New Year", () => {
  const s = M.initial();
  s.entries = [
    { id: "leap", date: "2020-02-29", values: { weight: 80 } },
    { id: "march", date: "2023-03-01", values: { weight: 200 } },
    { id: "dec", date: "2024-12-31", values: { weight: 90 } },
    { id: "jan", date: "2025-01-01", values: { weight: 100 } },
  ];
  const leap = chartData(
    s,
    s.metrics[0],
    "Week flow",
    4,
    0,
    "2024-02-29",
    0,
    "years",
  );
  expect(leap.points.at(-1)?.average).toBe(80);
  const missing = chartData(
    s,
    s.metrics[0],
    "Week flow",
    1,
    0,
    "2024-02-29",
    0,
    "years",
  );
  expect(missing.points.at(-1)?.average).toBeUndefined();
  const newYear = chartData(
    s,
    s.metrics[0],
    "Week flow",
    1,
    0,
    "2026-01-02",
    0,
    "years",
  );
  expect(newYear.points.find((p) => p.date === "2025-12-31")?.average).toBe(90);
  expect(newYear.points.find((p) => p.date === "2026-01-01")?.average).toBe(
    100,
  );
});
