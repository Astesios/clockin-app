import test from "node:test";
import assert from "node:assert/strict";
import {
  WORKLOG_FILENAME,
  WORKLOG_HEADER,
  parseCsv,
  parseWorkLogCsv,
  recordsToCsv,
} from "../src/backup.js";
import { DAY_STATUS, dayStatus } from "../src/core.js";

const DEC18 = new Date(2026, 11, 18, 17, 0);
const data = {
  version: 1,
  startedAt: "2026-12-01",
  records: {
    "2026-12-01": { date: "2026-12-01", leave: false, checkIn: "08:00", checkOut: "19:30" },
    "2026-12-02": { date: "2026-12-02", leave: true, checkIn: null, checkOut: null },
    "2026-12-18": { date: "2026-12-18", leave: false, checkIn: "08:30", checkOut: null },
  },
};

test("WorkLog.csv has the fixed filename and header columns", () => {
  assert.equal(WORKLOG_FILENAME, "WorkLog.csv");
  assert.deepEqual([...WORKLOG_HEADER], [
    "日期",
    "星期",
    "类型",
    "上班时间",
    "下班时间",
    "时间跨度(小时)",
    "固定休息(小时)",
    "净工时(小时)",
    "状态",
  ]);
});

test("CSV export includes a BOM, mixed record kinds and computed net hours", () => {
  const csv = recordsToCsv(data, DEC18);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.startsWith("\uFEFF日期,星期,类型,上班时间,下班时间"));
  assert.match(csv, /2026-12-01,周二,上班,08:00,19:30,11\.50,2\.00,9\.50,完成/);
  assert.match(csv, /2026-12-02,周三,请假,,,,0\.00,8\.50,请假/);
  assert.match(csv, /2026-12-18,周五,上班,08:30,,8\.50,2\.00,6\.50,进行中/);
});

test("the exported CSV round-trips through the CSV importer", () => {
  const now = new Date(2026, 11, 18, 17, 0);
  const csv = recordsToCsv(data, now);
  const parsed = parseWorkLogCsv(csv);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.startedAt, "2026-12-01");
  assert.deepEqual(parsed.records, data.records);
});

test("CSV importer accepts common English and minimal Chinese headers", () => {
  const english = parseWorkLogCsv(`Date,Start,End,Leave
2026-12-01,8:00,19:30,no
2026-12-02,,,yes
`);
  assert.deepEqual(english.records["2026-12-01"], {
    date: "2026-12-01",
    leave: false,
    checkIn: "08:00",
    checkOut: "19:30",
  });
  assert.deepEqual(english.records["2026-12-02"], {
    date: "2026-12-02",
    leave: true,
    checkIn: null,
    checkOut: null,
  });

  const chinese = parseWorkLogCsv("\uFEFF日期,是否请假,上班时间,下班时间\n2026/12/03,否,09:00,18:00\n2026/12/04,是,,\n");
  assert.equal(chinese.records["2026-12-03"].checkIn, "09:00");
  assert.equal(chinese.records["2026-12-04"].leave, true);
  assert.equal(chinese.records["2026-12-03"].checkOut, "18:00");
});

test("CSV parser handles quotes, commas and embedded newlines", () => {
  const rows = parseCsv('a,"b,c","line 1\nline 2"\r\n1,2,3\n');
  assert.deepEqual(rows[0], ["a", "b,c", "line 1\nline 2"]);
  assert.deepEqual(rows[1], ["1", "2", "3"]);
});

test("CSV importer rejects bad input with a helpful message", () => {
  assert.throws(() => parseWorkLogCsv(""), /空文件/);
  assert.throws(() => parseWorkLogCsv("foo,bar\n1,2\n"), /无法识别 WorkLog\.csv 格式/);
  assert.throws(() => parseWorkLogCsv("日期\n2026-12-01\n"), /至少需要/);
  assert.throws(
    () => parseWorkLogCsv("日期,上班时间,下班时间\n2026-13-01,08:00,19:00\n"),
    /第 2 行的日期格式无效/,
  );
  assert.throws(
    () => parseWorkLogCsv("日期,上班时间,下班时间\n2026-12-01,25:00,19:00\n"),
    /上班时间格式无效/,
  );
  assert.throws(
    () => parseWorkLogCsv("日期,上班时间,下班时间\n2026-12-01,08:00,19:00\n2026-12-02,,19:00\n"),
    /缺少上班时间/,
  );
  assert.throws(
    () => parseWorkLogCsv("日期,上班时间,下班时间\n2026-12-01,,\n"),
    /没有可导入的打卡记录/,
  );
});

test("working and missing-out rows are distinguishable in CSV status output", () => {
  const today = "2026-12-18";
  assert.equal(
    dayStatus(data.records[today], today, { today }),
    DAY_STATUS.WORKING,
  );
  assert.equal(
    dayStatus(data.records["2026-12-01"], "2026-12-01", { today }),
    DAY_STATUS.DONE,
  );
});

test("imports the headerless 3-column shortcut punch log", () => {
  const parsed = parseWorkLogCsv(`
上班,2026-11-02 08:45:00,0
下班,2026-11-02 19:36:00,
上班,2026-12-18 08:57:59,0
上班,2026-12-18 16:07:37,0
下班,2026-12-18 18:12:30,
上班,2026-12-21 08:57:17,0
`);
  assert.equal(parsed.startedAt, "2026-11-02");
  assert.equal(Object.keys(parsed.records).length, 3);
  assert.deepEqual(parsed.records["2026-11-02"], {
    date: "2026-11-02",
    leave: false,
    checkIn: "08:45",
    checkOut: "19:36",
  });
  assert.deepEqual(parsed.records["2026-12-18"], {
    date: "2026-12-18",
    leave: false,
    checkIn: "08:57",
    checkOut: "18:12",
  });
  assert.deepEqual(parsed.records["2026-12-21"], {
    date: "2026-12-21",
    leave: false,
    checkIn: "08:57",
    checkOut: null,
  });
});

test("accepts an optional 班次 header on the 3-column punch log", () => {
  const parsed = parseWorkLogCsv(`班次,打卡时间,净工时（小时）
上班,2026-11-05 08:05:11,0
下班,2026-11-05 17:14:56,7.16
`);
  assert.equal(Object.keys(parsed.records).length, 1);
  assert.equal(parsed.records["2026-11-05"].checkIn, "08:05");
  assert.equal(parsed.records["2026-11-05"].checkOut, "17:14");
});

test("rejects unsupported event types and orphan check-outs in the punch log", () => {
  assert.throws(
    () => parseWorkLogCsv("下班,2026-11-02 19:36:00,\n"),
    /有下班打卡但缺少上班打卡/,
  );
  assert.throws(
    () => parseWorkLogCsv("请假,2026-11-03 00:00:00,8.5\n"),
    /班次只能是「上班」或「下班」/,
  );
  assert.throws(
    () => parseWorkLogCsv("班次,打卡时间,净工时（小时）\n"),
    /没有可导入的打卡记录/,
  );
});
