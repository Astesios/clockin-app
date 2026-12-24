// Pure scheduling, attendance and monthly-target logic for clockin-app.
// No DOM, no storage, no network: every function here is deterministic.
//
// Record shape:
//   { date: "YYYY-MM-DD", leave: false, checkIn: "08:30" | null, checkOut: "18:00" | null }

export const APP_VERSION = 1;
export const DAILY_TARGET_HOURS = 8.5;
export const BREAK_HOURS = 2;
export const CLOCK_IN_START = "08:00";
export const CLOCK_IN_END = "09:00";
export const FIXED_BREAKS = Object.freeze([
  { start: "12:00", end: "13:30", hours: 1.5 },
  { start: "17:30", end: "18:00", hours: 0.5 },
]);
// 0 = Sunday … 6 = Saturday. Default work week is Monday–Friday.
export const WORKDAYS = Object.freeze([1, 2, 3, 4, 5]);
export const WEEKDAY_NAMES = Object.freeze(["周日", "周一", "周二", "周三", "周四", "周五", "周六"]);
export const WEEKDAY_NAMES_MONDAY_FIRST = Object.freeze(["周一", "周二", "周三", "周四", "周五", "周六", "周日"]);

export const DAY_STATUS = Object.freeze({
  PRE: "pre",
  FUTURE: "future",
  REST: "rest",
  PENDING: "pending",
  WORKING: "working",
  DONE: "done",
  LEAVE: "leave",
  MISSING: "missing",
  MISSING_OUT: "missing-out",
  INVALID: "invalid",
});

export function pad2(value) {
  return String(value).padStart(2, "0");
}

export function dateKeyFromDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function todayKey(now = new Date()) {
  return dateKeyFromDate(now);
}

export function isValidDateKey(key) {
  if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const [year, month, day] = key.split("-").map(Number);
  if (month < 1 || month > 12) return false;
  const date = new Date(year, month - 1, day);
  return dateKeyFromDate(date) === key;
}

export function parseDateKey(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function addDaysKey(key, delta) {
  const date = parseDateKey(key);
  date.setDate(date.getDate() + delta);
  return dateKeyFromDate(date);
}

export function monthKey(year, monthIndex) {
  return `${year}-${pad2(monthIndex + 1)}`;
}

export function monthKeyFromDateKey(key) {
  return key.slice(0, 7);
}

export function monthStartKey(year, monthIndex) {
  return `${year}-${pad2(monthIndex + 1)}-01`;
}

export function monthEndKey(year, monthIndex) {
  return dateKeyFromDate(new Date(year, monthIndex + 1, 0));
}

export function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

export function weekdayOfKey(key) {
  return parseDateKey(key).getDay();
}

export function weekdayName(key) {
  return WEEKDAY_NAMES[weekdayOfKey(key)];
}

export function isWorkdayKey(key, workdays = WORKDAYS) {
  return workdays.includes(weekdayOfKey(key));
}

export function timeToMinutes(value) {
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function minutesToTime(totalMinutes) {
  const normalized = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(normalized / 60))}:${pad2(normalized % 60)}`;
}

export function minutesOfDay(date) {
  return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
}

export function isInClockInWindow(date) {
  const minutes = minutesOfDay(date);
  return minutes >= timeToMinutes(CLOCK_IN_START) && minutes < timeToMinutes(CLOCK_IN_END);
}

export function clockInWindowLabel() {
  return `${CLOCK_IN_START}–${CLOCK_IN_END}`;
}

export function spanHours(checkIn, checkOut) {
  const start = timeToMinutes(checkIn);
  const end = timeToMinutes(checkOut);
  if (start === null || end === null) return 0;
  const diff = (end - start) / 60;
  return diff > 0 ? diff : 0;
}

function overlapMinutes(start, end, windowStart, windowEnd) {
  return Math.max(0, Math.min(end, windowEnd) - Math.max(start, windowStart));
}

function breakMinutesBetween(start, end) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  let total = 0;
  for (const breakWindow of FIXED_BREAKS) {
    const breakStart = timeToMinutes(breakWindow.start);
    const breakEnd = timeToMinutes(breakWindow.end);
    if (breakStart === null || breakEnd === null) continue;
    total += overlapMinutes(start, end, breakStart, breakEnd);
  }
  return total;
}

export function breakHoursBetween(start, end) {
  return breakMinutesBetween(start, end) / 60;
}

export function breakHoursForTimes(checkIn, checkOut) {
  const start = timeToMinutes(checkIn);
  const end = timeToMinutes(checkOut);
  if (start === null || end === null || end <= start) return 0;
  return breakHoursBetween(start, end);
}

export function netHoursFromTimes(checkIn, checkOut) {
  const start = timeToMinutes(checkIn);
  const end = timeToMinutes(checkOut);
  if (start === null || end === null || end <= start) return 0;
  return Math.max(0, (end - start) / 60 - breakHoursBetween(start, end));
}

export function createData(now = new Date()) {
  return { version: APP_VERSION, startedAt: todayKey(now), records: {} };
}

export function recordCredit(record, { now = new Date(), today = todayKey(now) } = {}) {
  if (!record) return 0;
  if (record.leave) return DAILY_TARGET_HOURS;
  if (record.checkIn && record.checkOut) return netHoursFromTimes(record.checkIn, record.checkOut);
  if (record.checkIn && !record.checkOut && record.date === today) {
    const start = timeToMinutes(record.checkIn);
    if (start === null) return 0;
    const end = minutesOfDay(now);
    if (end <= start) return 0;
    return Math.max(0, (end - start) / 60 - breakHoursBetween(start, end));
  }
  return 0;
}

export function dayStatus(record, key, { today = todayKey(), accountingStart = null } = {}) {
  if (key > today) return DAY_STATUS.FUTURE;
  if (record?.leave) return DAY_STATUS.LEAVE;
  if (record?.checkIn && record?.checkOut) {
    const start = timeToMinutes(record.checkIn);
    const end = timeToMinutes(record.checkOut);
    if (start === null || end === null || end <= start) return DAY_STATUS.INVALID;
    return DAY_STATUS.DONE;
  }
  if (record?.checkIn && !record?.checkOut) {
    return key === today ? DAY_STATUS.WORKING : DAY_STATUS.MISSING_OUT;
  }
  if (record?.checkOut && !record?.checkIn) return DAY_STATUS.INVALID;
  if (key === today) return isWorkdayKey(key) ? DAY_STATUS.PENDING : DAY_STATUS.REST;
  if (!isWorkdayKey(key)) return DAY_STATUS.REST;
  if (!accountingStart) return DAY_STATUS.PRE;
  if (key < accountingStart) return DAY_STATUS.PRE;
  return DAY_STATUS.MISSING;
}

function countWorkdays(startKey, endKey) {
  if (!startKey || !endKey || startKey > endKey) return 0;
  let count = 0;
  for (let key = startKey; key <= endKey; key = addDaysKey(key, 1)) {
    if (isWorkdayKey(key)) count += 1;
  }
  return count;
}

function earliestRecordKey(records, monthPrefix, asOf) {
  let earliest = null;
  for (const record of Object.values(records)) {
    if (!record?.date || !record.date.startsWith(monthPrefix) || record.date > asOf) continue;
    if (!earliest || record.date < earliest) earliest = record.date;
  }
  return earliest;
}

/**
 * Monthly accounting.
 *
 * The accounting window starts at the later of:
 *   - the first day of the month,
 *   - the first day this app started tracking (data.startedAt).
 * If an imported / restored record predates that, it pulls the window earlier.
 * That way installing the app mid-month never invents missing days before you
 * started using it. For a month with no records and no tracking yet, the month
 * is simply untracked (no target).
 */
export function getMonthStats(data, year, monthIndex, now = new Date()) {
  const today = todayKey(now);
  const targetMonth = monthKey(year, monthIndex);
  const currentMonth = monthKeyFromDateKey(today);
  const startOfMonth = monthStartKey(year, monthIndex);
  const endOfMonth = monthEndKey(year, monthIndex);
  const isCurrent = targetMonth === currentMonth;
  const isPast = targetMonth < currentMonth;
  const isFuture = targetMonth > currentMonth;

  const empty = {
    year,
    monthIndex,
    targetMonth,
    startOfMonth,
    endOfMonth,
    today,
    isCurrent,
    isPast,
    isFuture,
    tracked: false,
    startKey: null,
    asOfKey: null,
    elapsedWorkdays: 0,
    workdaysInMonth: countWorkdays(startOfMonth, endOfMonth),
    targetHours: 0,
    fullMonthTarget: 0,
    creditedHours: 0,
    average: null,
    aheadHours: 0,
    enough: false,
    remainingWorkdays: 0,
    records: [],
  };

  if (isFuture) return empty;

  const asOf = isCurrent ? today : endOfMonth;
  const monthPrefix = `${year}-${pad2(monthIndex + 1)}-`;
  const monthRecords = Object.values(data.records)
    .filter((record) => record?.date?.startsWith(monthPrefix) && record.date <= asOf)
    .sort((a, b) => a.date.localeCompare(b.date));

  const startedAt = isValidDateKey(data.startedAt) ? data.startedAt : null;
  const earliest = earliestRecordKey(data.records, monthPrefix, asOf);

  let startKey = null;
  if (earliest) {
    if (startedAt && startedAt <= asOf) {
      const trackingStart = startedAt > startOfMonth ? startedAt : startOfMonth;
      startKey = earliest < trackingStart ? earliest : trackingStart;
    } else {
      startKey = earliest;
    }
  } else if (startedAt && startedAt <= asOf) {
    startKey = startedAt > startOfMonth ? startedAt : startOfMonth;
  }

  if (!startKey) {
    return { ...empty, asOfKey: asOf, records: monthRecords };
  }

  const elapsedWorkdays = countWorkdays(startKey, asOf);
  const targetHours = elapsedWorkdays * DAILY_TARGET_HOURS;
  let creditedHours = 0;
  for (const record of monthRecords) {
    creditedHours += recordCredit(record, { now, today });
  }

  const average = elapsedWorkdays > 0 ? creditedHours / elapsedWorkdays : null;
  const aheadHours = targetHours > 0 ? creditedHours - targetHours : 0;
  const enough = targetHours > 0 && creditedHours + 1e-9 >= targetHours;
  const workdaysInMonth = countWorkdays(startOfMonth, endOfMonth);
  const remainingWorkdays = isCurrent
    ? countWorkdays(addDaysKey(today, 1), endOfMonth)
    : 0;

  return {
    ...empty,
    tracked: true,
    startKey,
    asOfKey: asOf,
    elapsedWorkdays,
    workdaysInMonth,
    targetHours,
    fullMonthTarget: workdaysInMonth * DAILY_TARGET_HOURS,
    creditedHours,
    average,
    aheadHours,
    enough,
    remainingWorkdays,
    records: monthRecords,
  };
}

function expectedCheckoutMinutes(record) {
  if (!record?.checkIn) return null;
  const start = timeToMinutes(record.checkIn);
  if (start === null) return null;
  const targetMinutes = DAILY_TARGET_HOURS * 60;
  let end = start + targetMinutes;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const next = start + targetMinutes + breakMinutesBetween(start, end);
    if (next === end) return end;
    end = next;
  }
  return end;
}

export function getTodayInfo(data, now = new Date()) {
  const today = todayKey(now);
  const year = now.getFullYear();
  const monthIndex = now.getMonth();
  const monthStats = getMonthStats(data, year, monthIndex, now);
  const record = data.records[today] ?? null;
  const status = dayStatus(record, today, {
    today,
    accountingStart: monthStats.startKey,
  });
  const isWorkday = isWorkdayKey(today);
  const windowOpen = isInClockInWindow(now);
  const expectedOut = expectedCheckoutMinutes(record);
  const netToday = recordCredit(record, { now, today });

  return {
    today,
    year,
    monthIndex,
    monthStats,
    record,
    status,
    isWorkday,
    windowOpen,
    clockInWindow: { start: CLOCK_IN_START, end: CLOCK_IN_END },
    expectedOut: expectedOut === null ? null : minutesToTime(expectedOut),
    netToday,
    targetToday: DAILY_TARGET_HOURS,
    remainingToday: Math.max(0, DAILY_TARGET_HOURS - netToday),
    canStopToday: monthStats.enough && isWorkday,
  };
}

function leadingMondayFirst(year, monthIndex) {
  return (new Date(year, monthIndex, 1).getDay() + 6) % 7;
}

export function buildCalendar(data, year, monthIndex, now = new Date()) {
  const stats = getMonthStats(data, year, monthIndex, now);
  const today = todayKey(now);
  const cells = [];
  const leading = leadingMondayFirst(year, monthIndex);

  for (let i = 0; i < leading; i += 1) {
    cells.push({ key: null, empty: true });
  }

  for (let day = 1; day <= daysInMonth(year, monthIndex); day += 1) {
    const key = `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
    const record = data.records[key] ?? null;
    const status = dayStatus(record, key, {
      today,
      accountingStart: stats.startKey,
    });
    cells.push({
      key,
      empty: false,
      day,
      weekday: weekdayOfKey(key),
      weekdayName: weekdayName(key),
      isWorkday: isWorkdayKey(key),
      isToday: key === today,
      isFuture: key > today,
      record,
      status,
      hours: recordCredit(record, { now, today }),
    });
  }

  return { year, monthIndex, cells, leading, stats };
}

export function normalizeRecord(date, raw) {
  if (!raw || typeof raw !== "object") throw new Error(`记录 ${date} 格式无效。`);
  const leave = raw.leave === true;
  let checkIn = raw.checkIn ?? null;
  let checkOut = raw.checkOut ?? null;

  if (checkIn !== null && timeToMinutes(checkIn) === null) {
    throw new Error(`记录 ${date} 的上班时间格式无效，应为 HH:mm。`);
  }
  if (checkOut !== null && timeToMinutes(checkOut) === null) {
    throw new Error(`记录 ${date} 的下班时间格式无效，应为 HH:mm。`);
  }
  if (checkOut !== null && checkIn === null) {
    throw new Error(`记录 ${date} 有下班时间但缺少上班时间。`);
  }
  if (leave) {
    checkIn = null;
    checkOut = null;
  }
  if (!leave && checkIn === null && checkOut === null) return null;

  return { date, leave, checkIn, checkOut };
}

export function normalizeData(raw, now = new Date()) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("备份文件不是有效的 JSON 对象。");
  }
  if (raw.version !== undefined && raw.version !== APP_VERSION) {
    throw new Error(`不支持的备份版本：${raw.version}`);
  }
  if (!raw.records || typeof raw.records !== "object" || Array.isArray(raw.records)) {
    throw new Error("备份文件缺少 records 数据。");
  }

  const records = {};
  const entries = Object.entries(raw.records);
  if (entries.length > 10000) throw new Error("记录数量过多，无法导入。");

  for (const [key, value] of entries) {
    if (!isValidDateKey(key)) throw new Error(`备份中有无效日期：${key}`);
    const record = value && typeof value === "object" ? { ...value, date: key } : value;
    const normalized = normalizeRecord(key, record);
    if (normalized) records[key] = normalized;
  }

  let startedAt = raw.startedAt;
  if (!isValidDateKey(startedAt)) {
    const keys = Object.keys(records).sort();
    startedAt = keys.length ? keys[0] : todayKey(now);
  }

  return { version: APP_VERSION, startedAt, records };
}

export function exportBundle(data, now = new Date()) {
  return {
    app: "clockin-app",
    version: APP_VERSION,
    exportedAt: now.toISOString(),
    startedAt: data.startedAt,
    records: data.records,
  };
}

export function roundHours(value) {
  return Math.round(Number(value) * 100) / 100;
}

export function formatHours(value) {
  return `${roundHours(value).toFixed(2)}h`;
}

export function formatHoursShort(value) {
  return `${roundHours(value).toFixed(1)}h`;
}

export function formatSignedHours(value) {
  const rounded = roundHours(value);
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "";
  return `${sign}${Math.abs(rounded).toFixed(2)}h`;
}
