import test from "node:test";
import assert from "node:assert/strict";
import {
  APP_VERSION,
  DAILY_TARGET_HOURS,
  BREAK_HOURS,
  DAY_STATUS,
  buildCalendar,
  createData,
  dayStatus,
  exportBundle,
  getMonthStats,
  getTodayInfo,
  isInClockInWindow,
  isWorkdayKey,
  minutesToTime,
  netHoursFromTimes,
  normalizeData,
  normalizeRecord,
  recordCredit,
  timeToMinutes,
  todayKey,
  weekdayName,
} from "../src/core.js";

const DEC18 = new Date(2026, 11, 18, 17, 30);
const DEC19 = new Date(2026, 11, 19, 10, 0);
const DEC21 = new Date(2026, 11, 21, 9, 0);

function dataWith(records, startedAt = "2026-12-18") {
  return { version: APP_VERSION, startedAt, records };
}

test("time helpers and clock-in window boundaries", () => {
  assert.equal(timeToMinutes("08:00"), 480);
  assert.equal(timeToMinutes("18:30"), 1110);
  assert.equal(timeToMinutes("24:00"), null);
  assert.equal(timeToMinutes("08:60"), null);
  assert.equal(minutesToTime(1110), "18:30");
  assert.equal(minutesToTime(1470), "00:30");

  assert.equal(isInClockInWindow(new Date(2026, 11, 18, 7, 59, 59)), false);
  assert.equal(isInClockInWindow(new Date(2026, 11, 18, 8, 0, 0)), true);
  assert.equal(isInClockInWindow(new Date(2026, 11, 18, 8, 59, 59)), true);
  assert.equal(isInClockInWindow(new Date(2026, 11, 18, 9, 0, 0)), false);
});

test("net hours subtract only time overlapping the two break windows", () => {
  assert.equal(BREAK_HOURS, 2);
  assert.equal(DAILY_TARGET_HOURS, 8.5);
  assert.equal(netHoursFromTimes("08:30", "19:00"), 8.5);
  assert.equal(netHoursFromTimes("08:30", "18:00"), 7.5);
  assert.equal(netHoursFromTimes("08:30", "12:00"), 3.5);
  assert.equal(netHoursFromTimes("08:30", "09:00"), 0.5);
  assert.equal(netHoursFromTimes("12:00", "13:30"), 0);
  assert.equal(netHoursFromTimes("17:30", "18:00"), 0);
  assert.equal(netHoursFromTimes("17:45", "18:15"), 0.25);
  assert.equal(netHoursFromTimes("18:00", "08:30"), 0);
  assert.equal(netHoursFromTimes(null, "18:00"), 0);
});

test("a checked-in record accrues live net hours only on its own day", () => {
  const record = {
    date: "2026-12-18",
    leave: false,
    checkIn: "08:30",
    checkOut: null,
  };
  const now = new Date(2026, 11, 18, 17, 0);
  assert.equal(recordCredit(record, { now }), 7.0);
  assert.equal(recordCredit({ ...record, date: "2026-12-17" }, { now }), 0);
  assert.equal(recordCredit({ ...record, checkIn: "08:30", checkOut: "19:00" }, { now }), 8.5);
  assert.equal(recordCredit({ ...record, leave: true }, { now }), 8.5);
});

test("live net hours stay flat during both break windows", () => {
  const record = {
    date: "2026-12-18",
    leave: false,
    checkIn: "08:30",
    checkOut: null,
  };
  const live = (hours, minutes) => recordCredit(record, { now: new Date(2026, 11, 18, hours, minutes) });
  assert.equal(live(12, 45), 3.5);
  assert.equal(live(13, 30), 3.5);
  assert.equal(live(17, 30), 7.5);
  assert.equal(live(17, 45), 7.5);
  assert.equal(live(18, 0), 7.5);
  assert.equal(live(18, 30), 8.0);
});

test("day status covers leave, working, done, missing and pre-tracking days", () => {
  assert.equal(dayStatus(null, "2026-12-18", { today: "2026-12-18" }), DAY_STATUS.PENDING);
  assert.equal(dayStatus(null, "2026-12-19", { today: "2026-12-18" }), DAY_STATUS.FUTURE);
  assert.equal(dayStatus(null, "2026-12-12", { today: "2026-12-18" }), DAY_STATUS.REST);
  assert.equal(dayStatus(null, "2026-12-17", { today: "2026-12-18", accountingStart: "2026-12-18" }), DAY_STATUS.PRE);
  assert.equal(dayStatus(null, "2026-12-17", { today: "2026-12-18", accountingStart: "2026-12-01" }), DAY_STATUS.MISSING);
  assert.equal(
    dayStatus({ date: "2026-12-18", leave: true, checkIn: null, checkOut: null }, "2026-12-18", {
      today: "2026-12-18",
    }),
    DAY_STATUS.LEAVE,
  );
  assert.equal(
    dayStatus({ date: "2026-12-18", leave: false, checkIn: "08:30", checkOut: null }, "2026-12-18", {
      today: "2026-12-18",
    }),
    DAY_STATUS.WORKING,
  );
  assert.equal(
    dayStatus({ date: "2026-12-17", leave: false, checkIn: "08:30", checkOut: null }, "2026-12-17", {
      today: "2026-12-18",
    }),
    DAY_STATUS.MISSING_OUT,
  );
  assert.equal(
    dayStatus({ date: "2026-12-18", leave: false, checkIn: "08:30", checkOut: "19:00" }, "2026-12-18", {
      today: "2026-12-18",
    }),
    DAY_STATUS.DONE,
  );
  assert.equal(
    dayStatus({ date: "2026-12-18", leave: false, checkIn: "19:00", checkOut: "08:30" }, "2026-12-18", {
      today: "2026-12-18",
    }),
    DAY_STATUS.INVALID,
  );
  assert.equal(dayStatus(null, "2026-12-25", { today: "2026-12-18" }), DAY_STATUS.FUTURE);
});

test("mid-month adoption starts the target on the first tracking day", () => {
  const data = createData(DEC18);
  const stats = getMonthStats(data, 2026, 11, DEC18);
  assert.equal(data.startedAt, "2026-12-18");
  assert.equal(stats.startKey, "2026-12-18");
  assert.equal(stats.elapsedWorkdays, 1);
  assert.equal(stats.targetHours, 8.5);
  assert.equal(stats.creditedHours, 0);
  assert.equal(stats.average, 0);
  assert.equal(stats.enough, false);

  // Sunday 12/20 has no additional workday; Monday 12/21 adds one.
  const sunday = getMonthStats(data, 2026, 11, new Date(2026, 11, 20, 12, 0));
  assert.equal(sunday.elapsedWorkdays, 1);
  const monday = getMonthStats(data, 2026, 11, DEC21);
  assert.equal(monday.elapsedWorkdays, 2);
  assert.equal(monday.targetHours, 17);
});

test("leave counts as a full 8.5-hour day and completes the target", () => {
  const data = dataWith({ "2026-12-18": { date: "2026-12-18", leave: true, checkIn: null, checkOut: null } });
  const stats = getMonthStats(data, 2026, 11, DEC18);
  assert.equal(stats.creditedHours, 8.5);
  assert.equal(stats.targetHours, 8.5);
  assert.equal(stats.average, 8.5);
  assert.equal(stats.aheadHours, 0);
  assert.equal(stats.enough, true);
  const today = getTodayInfo(data, DEC18);
  assert.equal(today.status, DAY_STATUS.LEAVE);
  assert.equal(today.netToday, 8.5);
  assert.equal(today.canStopToday, true);
});

test("working through the day updates live monthly credit and canStopToday", () => {
  const data = dataWith({ "2026-12-18": { date: "2026-12-18", leave: false, checkIn: "08:30", checkOut: null } });
  const afternoon = getTodayInfo(data, new Date(2026, 11, 18, 17, 0));
  assert.equal(afternoon.status, DAY_STATUS.WORKING);
  assert.equal(afternoon.netToday, 7.0);
  assert.equal(afternoon.monthStats.creditedHours, 7.0);
  assert.equal(afternoon.canStopToday, false);
  assert.equal(afternoon.expectedOut, "19:00");

  const evening = getTodayInfo(data, new Date(2026, 11, 18, 19, 0));
  assert.equal(evening.netToday, 8.5);
  assert.equal(evening.canStopToday, true);
  assert.equal(evening.monthStats.enough, true);
  assert.equal(evening.remainingToday, 0);
});

test("expected checkout accounts for break overlap on later check-ins", () => {
  const data = dataWith({
    "2026-12-18": { date: "2026-12-18", leave: false, checkIn: "12:15", checkOut: null },
  });
  const info = getTodayInfo(data, new Date(2026, 11, 18, 12, 30));
  assert.equal(info.expectedOut, "22:30");
});

test("a past day with no checkout earns nothing, while weekend overtime does earn credit", () => {
  const missing = dataWith({
    "2026-12-17": { date: "2026-12-17", leave: false, checkIn: "08:30", checkOut: null },
  }, "2026-12-17");
  const stats = getMonthStats(missing, 2026, 11, DEC18);
  assert.equal(stats.creditedHours, 0);
  assert.equal(stats.elapsedWorkdays, 2);

  assert.equal(isWorkdayKey("2026-12-19"), false);
  assert.equal(isWorkdayKey("2026-12-21"), true);
  const weekend = dataWith({
    "2026-12-19": { date: "2026-12-19", leave: false, checkIn: "08:30", checkOut: "19:00" },
  });
  const weekendStats = getMonthStats(weekend, 2026, 11, DEC19);
  assert.equal(weekendStats.elapsedWorkdays, 1);
  assert.equal(weekendStats.targetHours, 8.5);
  assert.equal(weekendStats.creditedHours, 8.5);
  assert.equal(weekendStats.enough, true);
});

test("enough hours banked before today lets today be skipped without a punch", () => {
  const make = (checkIn, checkOut) => ({
    "2026-12-14": { date: "2026-12-14", leave: false, checkIn, checkOut },
    "2026-12-15": { date: "2026-12-15", leave: false, checkIn, checkOut },
    "2026-12-16": { date: "2026-12-16", leave: false, checkIn, checkOut },
    "2026-12-17": { date: "2026-12-17", leave: false, checkIn, checkOut },
  });

  // Mon–Fri target through Friday 12/18: 8.5 * 5 = 42.5h.
  // Four 07:30–19:00 days = 9.5h each = 38h. Still short of today's target.
  const short = getTodayInfo(dataWith(make("07:30", "19:00"), "2026-12-14"), DEC18);
  assert.equal(short.monthStats.targetHours, 42.5);
  assert.equal(short.monthStats.creditedHours, 38);
  assert.equal(short.monthStats.enough, false);
  assert.equal(short.canStopToday, false);
  assert.equal(short.status, DAY_STATUS.PENDING);

  // Four 07:00–20:00 days = 11h each = 44h. The bank covers today's target,
  // so the app can tell the user they do not need to punch in today.
  const banked = getTodayInfo(dataWith(make("07:00", "20:00"), "2026-12-14"), DEC18);
  assert.equal(banked.monthStats.creditedHours, 44);
  assert.equal(banked.monthStats.enough, true);
  assert.equal(banked.monthStats.aheadHours, 1.5);
  assert.equal(banked.canStopToday, true);
});

test("the monthly target grows with elapsed workdays and imported records pull the start earlier", () => {
  const midMonth = dataWith({}, "2026-12-18");
  const dec = getMonthStats(midMonth, 2026, 11, DEC18);
  assert.equal(dec.startKey, "2026-12-18");
  assert.equal(dec.elapsedWorkdays, 1);
  assert.equal(dec.workdaysInMonth, 23); // December 2026 has 23 weekdays
  assert.equal(dec.fullMonthTarget, 195.5);
  assert.ok(dec.average !== null);

  const imported = dataWith({
    "2026-12-01": { date: "2026-12-01", leave: true, checkIn: null, checkOut: null },
  }, "2026-12-18");
  const importedStats = getMonthStats(imported, 2026, 11, DEC18);
  assert.equal(importedStats.startKey, "2026-12-01");
  assert.equal(importedStats.elapsedWorkdays, 14);
  assert.equal(importedStats.targetHours, 119);
  assert.equal(importedStats.creditedHours, 8.5);
});

test("a month before tracking with no records is untracked, not a giant deficit", () => {
  const data = dataWith({}, "2026-12-18");
  const nov = getMonthStats(data, 2026, 10, DEC18);
  assert.equal(nov.tracked, false);
  assert.equal(nov.targetHours, 0);
  assert.equal(nov.startKey, null);
  assert.equal(nov.asOfKey, "2026-11-30");
  assert.equal(nov.elapsedWorkdays, 0);
  assert.equal(nov.average, null);
  assert.equal(nov.enough, false);
});

test("calendar cells start on Monday and mark pre/future/today/rest", () => {
  const data = dataWith({}, "2026-12-18");
  const calendar = buildCalendar(data, 2026, 11, DEC18);
  assert.equal(calendar.cells.length, 32); // 31 days + one leading Monday-first empty slot
  assert.equal(calendar.cells[0].empty, true);
  assert.equal(calendar.cells[1].key, "2026-12-01");
  assert.equal(calendar.cells.find((cell) => cell.key === "2026-12-17").status, DAY_STATUS.PRE);
  assert.equal(calendar.cells.find((cell) => cell.key === "2026-12-18").isToday, true);
  assert.equal(calendar.cells.find((cell) => cell.key === "2026-12-18").status, DAY_STATUS.PENDING);
  assert.equal(calendar.cells.find((cell) => cell.key === "2026-12-19").status, DAY_STATUS.FUTURE);
  assert.equal(calendar.cells.find((cell) => cell.key === "2026-12-12").status, DAY_STATUS.REST);
  assert.equal(calendar.cells.find((cell) => cell.key === "2026-12-21").status, DAY_STATUS.FUTURE);
});

test("normalizeData validates imports, clears time fields on leave, and rejects bad input", () => {
  const imported = normalizeData({
    version: 1,
    startedAt: "2026-12-01",
    records: {
      "2026-12-18": { leave: true, checkIn: "08:30", checkOut: "18:00" },
      "2026-12-17": { leave: false, checkIn: "08:30", checkOut: "18:30" },
    },
  });
  assert.equal(imported.version, 1);
  assert.equal(imported.startedAt, "2026-12-01");
  assert.deepEqual(imported.records["2026-12-18"], {
    date: "2026-12-18",
    leave: true,
    checkIn: null,
    checkOut: null,
  });
  assert.equal(imported.records["2026-12-17"].checkIn, "08:30");

  assert.throws(() => normalizeData({ version: 1, records: { "not-a-date": {} } }), /无效日期/);
  assert.throws(() => normalizeData({ version: 1, records: { "2026-12-18": { checkIn: "25:00" } } }), /上班时间格式/);
  assert.throws(
    () => normalizeData({ version: 1, records: { "2026-12-18": { checkOut: "18:00" } } }),
    /缺少上班时间/,
  );
  assert.throws(() => normalizeData({ version: 2, records: {} }), /不支持的备份版本/);
  assert.throws(() => normalizeData({ version: 1 }), /缺少 records/);
  assert.equal(normalizeRecord("2026-12-18", { leave: false, checkIn: null, checkOut: null }), null);
  assert.equal(normalizeRecord("2026-12-18", { leave: false, checkIn: "08:30", checkOut: "18:00" }).checkOut, "18:00");
});

test("exportBundle includes data alongside app metadata", () => {
  const data = dataWith({});
  const bundle = exportBundle(data, DEC18);
  assert.equal(bundle.app, "clockin-app");
  assert.equal(bundle.version, 1);
  assert.equal(bundle.startedAt, "2026-12-18");
  assert.equal(bundle.exportedAt, DEC18.toISOString());
  assert.deepEqual(bundle.records, {});
  assert.equal(todayKey(DEC18), "2026-12-18");
  assert.equal(weekdayName("2026-12-18"), "周五");
});
