// Periods and derived figures of Tablero. The database returns sums; nothing here is stored.

const dayMs = 86400000;
const toDay = (date) => Date.parse(`${date}T00:00:00Z`) / dayMs;
const fromDay = (day) => new Date(day * dayMs).toISOString().slice(0, 10);
export const addDays = (date, days) => fromDay(toDay(date) + days);
export const daysBetween = (from, to) => toDay(to) - toDay(from) + 1;
const weekdayOf = (date) => (new Date(toDay(date) * dayMs).getUTCDay() + 6) % 7;

const businessDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
export const businessToday = (now = new Date()) => businessDate.format(now);

export const periods = { today: "Hoy", week: "7 días", days30: "30 días", month: "Este mes", custom: "Fechas" };
const comparisons = {
  today: "el mismo día de la semana anterior", week: "los 7 días anteriores", days30: "los 30 días anteriores",
  month: "el mes pasado a esta altura",
};

// Each period is compared with one of the same length: a day with the same weekday, a month with the
// same days of the month before, any other range with the days just before it.
export function periodRange(id, today, custom = {}) {
  if (id === "custom") {
    const { from, to } = custom;
    if (!from || !to || from > to || from > today || daysBetween(from, to) > 366) return null;
    const days = daysBetween(from, to);
    return { from, to, compareFrom: addDays(from, days === 1 ? -7 : -days),
      comparison: days === 1 ? comparisons.today : `los ${days} días anteriores` };
  }
  const from = { today, week: addDays(today, -6), days30: addDays(today, -29), month: `${today.slice(0, 8)}01` }[id];
  const compareFrom = id === "today" ? addDays(today, -7)
    : id === "month" ? `${addDays(from, -1).slice(0, 8)}01` : addDays(from, -daysBetween(from, today));
  return { from, to: today, compareFrom, comparison: comparisons[id] };
}

export const change = (current, previous) => previous > 0 ? (current - previous) / previous : null;

// Margin over what was sold with a known cost.
export const marginOf = ({ profit_cents: profit, costed_cents: costed }) => costed > 0 ? profit / costed : null;

const weekdays = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
export const weekdayLabels = weekdays.map((day) => day.slice(0, 3));
const shortDate = (date) => `${Number(date.slice(8))}/${Number(date.slice(5, 7))}`;

// Points of the main chart: hours for one day, days for a range, weeks when the days would not fit.
// Both values are null for what has not happened yet: the comparison stops at the same time.
export function chartPoints({ series, hourly, until }, { from, to, compareFrom }) {
  const lastDay = businessToday(new Date(Date.parse(until) - 1));
  const untilHour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", hourCycle: "h23" })
    .format(new Date(Date.parse(until) - 1)));
  const value = (current, bucket) => series.find((point) => point.current === current && point.bucket === bucket);
  if (hourly) {
    const used = series.map((point) => point.bucket);
    const first = Math.min(8, ...used);
    const last = Math.max(20, ...used);
    return Array.from({ length: last - first + 1 }, (_, index) => {
      const hour = first + index;
      const point = value(true, hour);
      const ahead = lastDay === from && hour > untilHour;
      return { label: `${hour} h`, title: `${hour} a ${hour + 1} h`,
        current: ahead ? null : point?.revenue_cents ?? 0, sales: point?.sales ?? 0,
        previous: ahead ? null : value(false, hour)?.revenue_cents ?? 0 };
    });
  }
  const days = daysBetween(from, to);
  const size = days > 62 ? 7 : 1;
  return Array.from({ length: Math.ceil(days / size) }, (_, index) => {
    const start = index * size;
    const end = Math.min(days, start + size) - 1;
    const sum = (current, field) => {
      let total = 0;
      for (let bucket = start; bucket <= end; bucket += 1) total += value(current, bucket)?.[field] ?? 0;
      return total;
    };
    const date = addDays(from, start);
    return {
      label: shortDate(date),
      title: size === 1 ? `${weekdays[weekdayOf(date)]} ${shortDate(date)}` : `${shortDate(date)} al ${shortDate(addDays(from, end))}`,
      previousTitle: size === 1 ? shortDate(addDays(compareFrom, start)) : undefined,
      current: date > lastDay ? null : sum(true, "revenue_cents"), sales: sum(true, "sales"),
      previous: date > lastDay ? null : sum(false, "revenue_cents"),
    };
  });
}

// Average sold per hour of each weekday, so a range with five Fridays does not favour Friday.
export function weekMap({ hours, until }, { from, to }) {
  if (!hours.length) return null;
  const lastDay = businessToday(new Date(Date.parse(until) - 1));
  const end = to < lastDay ? to : lastDay;
  const days = daysBetween(from, end);
  if (days < 7) return null;
  const counts = Array(7).fill(0);
  for (let index = 0; index < days; index += 1) counts[(weekdayOf(from) + index) % 7] += 1;
  const first = Math.min(...hours.map((cell) => cell.hour));
  const last = Math.max(...hours.map((cell) => cell.hour));
  const averages = new Map(hours.map((cell) => [`${cell.weekday - 1}:${cell.hour}`,
    { average: cell.revenue_cents / counts[cell.weekday - 1], sales: cell.sales / counts[cell.weekday - 1] }]));
  const rows = weekdays.map((name, weekday) => ({ name, short: weekdayLabels[weekday],
    cells: Array.from({ length: last - first + 1 }, (_, index) => ({
      hour: first + index, ...(averages.get(`${weekday}:${first + index}`) ?? { average: 0, sales: 0 }),
    })) }));
  const dayTotals = rows.map((row) => ({ name: row.name, average: row.cells.reduce((sum, cell) => sum + cell.average, 0) }));
  const all = rows.flatMap((row) => row.cells.map((cell) => ({ ...cell, name: row.name })));
  const opened = dayTotals.filter((day) => day.average > 0);
  return {
    rows, max: Math.max(...all.map((cell) => cell.average)),
    peak: all.reduce((best, cell) => cell.average > best.average ? cell : best),
    bestDay: opened.reduce((best, day) => day.average > best.average ? day : best),
    quietDay: opened.length > 1 ? opened.reduce((worst, day) => day.average < worst.average ? day : worst) : null,
  };
}

// Round steps for the axis: 1, 2 or 5 times a power of ten.
export function axisTicks(max) {
  if (!(max > 0)) return [0];
  const raw = max / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= raw);
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, index) => index * step);
}

const compact = (value, digits) => new Intl.NumberFormat("es-AR", { maximumFractionDigits: digits }).format(value);
export function compactMoney(cents) {
  const pesos = cents / 100;
  const size = Math.abs(pesos);
  if (size >= 1e6) return `$${compact(pesos / 1e6, size >= 1e7 ? 0 : 1)} M`;
  if (size >= 1e4) return `$${compact(pesos / 1e3, 0)} mil`;
  return `$${compact(pesos, 0)}`;
}
export const wholeMoney = (cents) => `${cents < 0 ? "−" : ""}$${compact(Math.abs(cents) / 100, 0)}`;
export const percent = (value) => `${compact(Math.abs(value) * 100, Math.abs(value) < 0.1 ? 1 : 0)} %`;
