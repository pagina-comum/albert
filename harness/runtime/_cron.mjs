// _cron.mjs - 5-field cron, zero dependencies. minute hour day-of-month month day-of-week.
// Supports *, lists, ranges, steps (*/15, 1-30/5), day-of-week 0-7 (0 and 7 are Sunday), and
// an optional "CRON_TZ=Area/City " prefix; without one, the process time zone (TZ) is used.
// Standard semantics: when both day-of-month and day-of-week are restricted, either matches.
// Names (MON, JAN) and extended syntax (L, W, ?) are refused, same as Claude Code's scheduler.

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day-of-month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day-of-week", min: 0, max: 7 },
];

function parseField(src, { name, min, max }) {
  const set = new Set();
  for (const part of src.split(",")) {
    const m = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
    if (!m) throw new Error(`cron ${name}: cannot parse "${part}"`);
    let lo = min;
    let hi = max;
    if (m[1] !== "*") {
      const [a, b] = m[1].split("-").map(Number);
      lo = a;
      hi = b === undefined ? (m[2] ? max : a) : b;
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (lo < min || hi > max || lo > hi || step < 1) throw new Error(`cron ${name}: "${part}" out of range ${min}-${max}`);
    for (let v = lo; v <= hi; v += step) set.add(v);
  }
  return { set, any: src === "*" };
}

export function parseCron(expr) {
  if (typeof expr !== "string") throw new Error("cron expression must be a string");
  let text = expr.trim();
  let timeZone;
  const tz = text.match(/^CRON_TZ=(\S+)\s+(.*)$/);
  if (tz) {
    timeZone = tz[1];
    text = tz[2];
    try {
      new Intl.DateTimeFormat("en-US", { timeZone });
    } catch {
      throw new Error(`cron: unknown time zone ${timeZone}`);
    }
  }
  const parts = text.split(/\s+/);
  if (parts.length !== 5) throw new Error(`cron: expected 5 fields, got ${parts.length}`);
  const f = parts.map((p, i) => parseField(p, FIELDS[i]));
  if (f[4].set.has(7)) f[4].set.add(0);
  return { minute: f[0], hour: f[1], dom: f[2], month: f[3], dow: f[4], timeZone, source: expr.trim() };
}

function wall(ms, timeZone) {
  if (!timeZone) {
    const d = new Date(ms);
    return { month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), dow: d.getDay() };
  }
  const p = {};
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short",
  });
  for (const { type, value } of fmt.formatToParts(new Date(ms))) p[type] = value;
  return {
    month: Number(p.month), day: Number(p.day), hour: Number(p.hour), minute: Number(p.minute),
    dow: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday),
  };
}

function dayMatches(c, w) {
  const domOk = c.dom.set.has(w.day);
  const dowOk = c.dow.set.has(w.dow);
  if (c.dom.any && c.dow.any) return true;
  if (c.dom.any) return dowOk;
  if (c.dow.any) return domOk;
  return domOk || dowOk;
}

/** True when `ms` (any second within the minute) is a firing minute. */
export function cronMatches(expr, ms) {
  const c = typeof expr === "string" ? parseCron(expr) : expr;
  const w = wall(ms, c.timeZone);
  return c.month.set.has(w.month) && dayMatches(c, w) && c.hour.set.has(w.hour) && c.minute.set.has(w.minute);
}

/** The first firing strictly after `fromMs`, as epoch ms, or null within ~4 years. */
export function nextRun(expr, fromMs = Date.now()) {
  const c = typeof expr === "string" ? parseCron(expr) : expr;
  let t = Math.floor(fromMs / 60000) * 60000 + 60000;
  const limit = fromMs + 4 * 366 * 86400000;
  while (t < limit) {
    const w = wall(t, c.timeZone);
    if (!c.month.set.has(w.month) || !dayMatches(c, w)) {
      t += ((23 - w.hour) * 60 + (60 - w.minute)) * 60000; // to the next local midnight
      continue;
    }
    if (!c.hour.set.has(w.hour)) {
      t += (60 - w.minute) * 60000;
      continue;
    }
    if (!c.minute.set.has(w.minute)) {
      t += 60000;
      continue;
    }
    return t;
  }
  return null;
}

/** Smallest gap between consecutive firings over the next `samples` firings, in minutes. */
export function minIntervalMinutes(expr, fromMs = Date.now(), samples = 60) {
  const c = typeof expr === "string" ? parseCron(expr) : expr;
  let prev = nextRun(c, fromMs);
  let min = Infinity;
  for (let i = 0; i < samples && prev != null; i++) {
    const n = nextRun(c, prev);
    if (n == null) break;
    min = Math.min(min, (n - prev) / 60000);
    prev = n;
  }
  return min;
}
