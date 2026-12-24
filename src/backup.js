// WorkLog.csv is the human-readable sync file; JSON stays the full backup.
// Export keeps the 9-column schema. Import also accepts the shortcut's
// headerless 3-column punch log (班次, 打卡时间, 净工时).

import {
  DAY_STATUS,
  breakHoursBetween,
  breakHoursForTimes,
  dateKeyFromDate,
  dayStatus,
  isValidDateKey,
  minutesOfDay,
  normalizeData,
  normalizeRecord,
  pad2,
  recordCredit,
  spanHours,
  timeToMinutes,
  todayKey,
  weekdayName,
} from "./core.js";

export const WORKLOG_FILENAME = "WorkLog.csv";
export const WORKLOG_HEADER = Object.freeze([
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

const STATUS_LABELS = {
  [DAY_STATUS.LEAVE]: "请假",
  [DAY_STATUS.DONE]: "完成",
  [DAY_STATUS.WORKING]: "进行中",
  [DAY_STATUS.MISSING_OUT]: "缺下班卡",
  [DAY_STATUS.INVALID]: "时间有误",
};

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function fixed(value) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(2) : "";
}

/**
 * Export every stored record, oldest first. Columns include both raw times and
 * the derived span/break/net numbers so the sheet can be checked independently.
 */
export function recordsToCsv(data, now = new Date()) {
  const today = dateKeyFromDate(now);

  const rows = Object.values(data.records)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((record) => {
      const status = dayStatus(record, record.date, { today, accountingStart: null });
      const leave = record.leave === true;
      const start = timeToMinutes(record.checkIn);
      const end = timeToMinutes(record.checkOut);
      let span = "";
      let net = "";
      let breakHours = "0.00";

      if (leave) {
        net = fixed(recordCredit(record, { now, today }));
      } else if (start !== null && end !== null) {
        span = fixed(spanHours(record.checkIn, record.checkOut));
        net = fixed(recordCredit(record, { now, today }));
        breakHours = fixed(breakHoursForTimes(record.checkIn, record.checkOut));
      } else if (record.date === today && start !== null && record.checkIn && !record.checkOut) {
        span = fixed(Math.max(0, (minutesOfDay(now) - start) / 60));
        net = fixed(recordCredit(record, { now, today }));
        breakHours = fixed(breakHoursBetween(start, minutesOfDay(now)));
      }

      return [
        record.date,
        weekdayName(record.date),
        leave ? "请假" : "上班",
        record.checkIn ?? "",
        record.checkOut ?? "",
        span,
        breakHours,
        net,
        STATUS_LABELS[status] ?? "",
      ].map(csvCell);
    });

  return `\uFEFF${[WORKLOG_HEADER, ...rows].map((row) => row.join(",")).join("\r\n")}\r\n`;
}

/** RFC 4180-style CSV reader with quoted cells and embedded newlines. */
export function parseCsv(text) {
  const source = String(text ?? "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }

    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i += 1;
      row.push(cell);
      cell = "";
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
    } else {
      cell += char;
    }
  }

  if (cell !== "" || row.length) {
    row.push(cell);
    if (row.some((value) => value.trim() !== "")) rows.push(row);
  }

  return rows;
}

function normalizeHeader(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_\-()（）]/g, "");
}

function columnIndex(headers, aliases) {
  const wanted = aliases.map(normalizeHeader);
  return headers.findIndex((header) => wanted.includes(normalizeHeader(header)));
}

function parseCsvDate(value) {
  const match = String(value ?? "")
    .trim()
    .match(/^(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})$/);
  if (!match) return null;
  const key = `${match[1]}-${pad2(Number(match[2]))}-${pad2(Number(match[3]))}`;
  return isValidDateKey(key) ? key : null;
}

function parseCsvTime(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const match = text.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${pad2(hours)}:${pad2(minutes)}`;
}

function truthyLeave(value) {
  return ["1", "true", "yes", "y", "是", "请假", "leave", "on"].includes(
    String(value ?? "").trim().toLowerCase(),
  );
}

function isPunchEventType(value) {
  return value === "上班" || value === "下班";
}

function isPunchLogHeader(row) {
  const type = normalizeHeader(row[0] ?? "");
  const time = normalizeHeader(row[1] ?? "");
  return (
    (type === "班次" || type === "类型") &&
    (time.includes("打卡时间") || time === "时间" || time === "date")
  );
}

function parsePunchTimestamp(value) {
  const text = String(value ?? "").trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const date = match[1];
  if (!isValidDateKey(date)) return null;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  const seconds = match[4] === undefined ? 0 : Number(match[4]);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  // Parse HH:mm:ss from the shortcut log, then keep the app's minute precision
  // so the existing WorkLog.csv export/import schema stays unchanged.
  return { date, time: `${pad2(hours)}:${pad2(minutes)}` };
}

/**
 * Shortcut-style punch log: no header, three columns
 *   上班,2026-11-02 08:45:00,0
 *   下班,2026-11-02 19:36:00,
 * The third column is ignored on import. Same-day punches are collapsed to the
 * earliest 上班 and the latest 下班, matching the app's one-span-per-day model.
 */
function parsePunchLogCsv(rows, startIndex) {
  const byDate = new Map();

  for (let rowIndex = startIndex; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row.some((value) => String(value ?? "").trim() !== "")) continue;

    const type = String(row[0] ?? "").trim();
    if (!isPunchEventType(type)) {
      throw new Error(
        `WorkLog.csv 第 ${rowIndex + 1} 行的班次只能是「上班」或「下班」：${type}`,
      );
    }

    const stamp = parsePunchTimestamp(row[1]);
    if (!stamp) {
      throw new Error(
        `WorkLog.csv 第 ${rowIndex + 1} 行的时间格式无效：${row[1] ?? ""}`,
      );
    }

    if (!byDate.has(stamp.date)) byDate.set(stamp.date, { ins: [], outs: [] });
    const day = byDate.get(stamp.date);
    if (type === "上班") day.ins.push(stamp.time);
    else day.outs.push(stamp.time);
  }

  const records = {};
  for (const [date, day] of byDate) {
    if (!day.ins.length) {
      if (day.outs.length) {
        throw new Error(`WorkLog.csv 中 ${date} 有下班打卡但缺少上班打卡。`);
      }
      continue;
    }

    const checkIn = [...day.ins].sort((a, b) => timeToMinutes(a) - timeToMinutes(b))[0];
    const checkOut = day.outs.length
      ? [...day.outs].sort((a, b) => timeToMinutes(a) - timeToMinutes(b))[
          day.outs.length - 1
        ]
      : null;
    const record = normalizeRecord(date, { date, leave: false, checkIn, checkOut });
    if (record) records[date] = record;
  }

  if (!Object.keys(records).length) {
    throw new Error("WorkLog.csv 中没有可导入的打卡记录。");
  }

  const firstDate = Object.keys(records).sort()[0];
  return normalizeData(
    { version: 1, startedAt: firstDate || todayKey(), records },
    new Date(),
  );
}

/**
 * Read a WorkLog.csv back into the app's normalized data shape.
 * Accepts the 9-column export, minimal header-based sheets with aliases such as
 * Date / Start / End / Leave, and the headerless 3-column shortcut punch log.
 */
export function parseWorkLogCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) throw new Error("WorkLog.csv 是空文件，没有可识别的记录。");

  const first = rows[0].map((value) => String(value ?? "").trim());
  if (isPunchLogHeader(first)) return parsePunchLogCsv(rows, 1);

  const firstHeader = normalizeHeader(first[0] ?? "");
  if (firstHeader === "日期" || firstHeader === "date") {
    return parseHeaderWorkLogCsv(rows);
  }
  if (isPunchEventType(first[0]) || parsePunchTimestamp(first[1])) {
    return parsePunchLogCsv(rows, 0);
  }

  throw new Error("无法识别 WorkLog.csv 格式：需要旧版表头或「上班/下班」打卡事件。");
}

function parseHeaderWorkLogCsv(rows) {
  const headers = rows[0].map((header) => header.trim());
  const dateIndex = columnIndex(headers, ["日期", "date"]);
  const checkInIndex = columnIndex(headers, [
    "上班时间",
    "上班",
    "上班打卡",
    "clockin",
    "checkin",
    "start",
  ]);
  const checkOutIndex = columnIndex(headers, [
    "下班时间",
    "下班",
    "下班打卡",
    "clockout",
    "checkout",
    "end",
  ]);
  const leaveIndex = columnIndex(headers, ["是否请假", "请假", "leave"]);
  const typeIndex = columnIndex(headers, ["类型", "type"]);
  const statusIndex = columnIndex(headers, ["状态", "status"]);

  if (dateIndex < 0) {
    throw new Error("无法识别 WorkLog.csv 表头：缺少「日期」列。");
  }
  if (checkInIndex < 0 && checkOutIndex < 0 && leaveIndex < 0 && typeIndex < 0) {
    throw new Error(
      "无法识别 WorkLog.csv 表头：至少需要「上班时间」「下班时间」或「是否请假」列。",
    );
  }

  const records = {};
  let skipped = 0;

  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row.some((value) => String(value ?? "").trim() !== "")) continue;

    const date = parseCsvDate(row[dateIndex]);
    if (!date) {
      throw new Error(`WorkLog.csv 第 ${rowIndex + 1} 行的日期格式无效：${row[dateIndex] ?? ""}`);
    }

    const leaveValue = leaveIndex >= 0 ? row[leaveIndex] : "";
    const typeValue = typeIndex >= 0 ? row[typeIndex] : "";
    const statusValue = statusIndex >= 0 ? row[statusIndex] : "";
    const leave =
      truthyLeave(leaveValue) ||
      String(typeValue).includes("请假") ||
      String(statusValue).includes("请假");

    let checkIn = checkInIndex >= 0 ? parseCsvTime(row[checkInIndex]) : null;
    let checkOut = checkOutIndex >= 0 ? parseCsvTime(row[checkOutIndex]) : null;

    if (!leave && checkInIndex >= 0 && String(row[checkInIndex] ?? "").trim() && checkIn === null) {
      throw new Error(`WorkLog.csv 第 ${rowIndex + 1} 行的上班时间格式无效：${row[checkInIndex]}`);
    }
    if (!leave && checkOutIndex >= 0 && String(row[checkOutIndex] ?? "").trim() && checkOut === null) {
      throw new Error(`WorkLog.csv 第 ${rowIndex + 1} 行的下班时间格式无效：${row[checkOutIndex]}`);
    }

    if (leave) {
      checkIn = null;
      checkOut = null;
    }
    if (!leave && checkIn === null && checkOut === null) {
      skipped += 1;
      continue;
    }

    try {
      const record = normalizeRecord(date, { date, leave, checkIn, checkOut });
      if (record) records[date] = record;
    } catch (error) {
      throw new Error(`WorkLog.csv 第 ${rowIndex + 1} 行：${error.message}`);
    }
  }

  if (!Object.keys(records).length) {
    if (skipped) throw new Error("WorkLog.csv 中没有可导入的打卡记录。");
    throw new Error("WorkLog.csv 中没有记录。");
  }

  const firstDate = Object.keys(records).sort()[0];
  return normalizeData(
    { version: 1, startedAt: firstDate || todayKey(), records },
    new Date(),
  );
}
