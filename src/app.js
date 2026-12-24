import {
  CLOCK_IN_END,
  CLOCK_IN_START,
  DAILY_TARGET_HOURS,
  DAY_STATUS,
  WEEKDAY_NAMES_MONDAY_FIRST,
  breakHoursForTimes,
  buildCalendar,
  dateKeyFromDate,
  dayStatus,
  formatHours,
  formatSignedHours,
  getMonthStats,
  getTodayInfo,
  isInClockInWindow,
  isWorkdayKey,
  minutesOfDay,
  netHoursFromTimes,
  normalizeData,
  parseDateKey,
  recordCredit,
  spanHours,
  timeToMinutes,
  todayKey,
  weekdayName,
} from "./core.js";
import { DATA_KEY, THEME_KEY, loadData, saveData, saveTheme } from "./store.js";
import { WORKLOG_FILENAME, parseWorkLogCsv, recordsToCsv } from "./backup.js";
import {
  SYNC_CONFIG_KEY,
  SyncRequestError,
  canonicalDataString,
  clearSyncConfig,
  decryptSyncData,
  encryptSyncData,
  fetchRemoteSync,
  loadSyncConfig,
  normalizeWorkerBase,
  planSync,
  pushRemoteSync,
  recordCount,
  saveSyncConfig,
} from "./sync.js";

const $ = (id) => document.getElementById(id);
const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const RING_RADIUS = 82;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const state = {
  data: loadData(),
  now: new Date(),
  viewYear: 0,
  viewMonth: 0,
  todayActionSig: "",
  lastCanStop: null,
  editingDate: null,
  pendingImport: null,
  installPrompt: null,
  swReady: false,
  confirmResolve: null,
  lastCursorEvent: null,
  syncConfig: loadSyncConfig(),
  syncStatus: "idle",
  syncError: "",
  syncBusy: false,
  syncAgain: false,
  syncTimer: null,
  syncGeneration: 0,
  syncPending: null,
};

state.now = new Date();
state.viewYear = state.now.getFullYear();
state.viewMonth = state.now.getMonth();
state.syncStatus = state.syncConfig ? "idle" : "unconfigured";

/* Helpers ------------------------------------------------------------------ */

function icon(name, extraClass = "") {
  return `<svg class="icon${extraClass ? ` ${extraClass}` : ""}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function formatClock(date) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function monthLabel(year, monthIndex) {
  return `${year} 年 ${monthIndex + 1} 月`;
}

function shortDate(key) {
  const date = parseDateKey(key);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function cloneData(data) {
  return JSON.parse(JSON.stringify(data));
}

function vibrate(pattern = 8) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // vibration is optional
  }
}

function weekdayText(key) {
  return weekdayName(key);
}

/* Status presentation ------------------------------------------------------ */

const STATUS_TEXT = {
  [DAY_STATUS.PRE]: "",
  [DAY_STATUS.FUTURE]: "",
  [DAY_STATUS.REST]: "休",
  [DAY_STATUS.PENDING]: "待打卡",
  [DAY_STATUS.WORKING]: "工作中",
  [DAY_STATUS.DONE]: "",
  [DAY_STATUS.LEAVE]: "请假",
  [DAY_STATUS.MISSING]: "未记录",
  [DAY_STATUS.MISSING_OUT]: "缺下班",
  [DAY_STATUS.INVALID]: "有误",
};

function calendarLabel(cell) {
  if (cell.status === DAY_STATUS.DONE) return `${cell.hours.toFixed(1)}h`;
  return STATUS_TEXT[cell.status] ?? "";
}

function calendarAria(cell) {
  const head = `${cell.day} 日 ${cell.weekdayName}`;
  switch (cell.status) {
    case DAY_STATUS.DONE:
      return `${head}，已完成，净工时 ${formatHours(cell.hours)}`;
    case DAY_STATUS.LEAVE:
      return `${head}，请假，计入 8.5 小时`;
    case DAY_STATUS.WORKING:
      return `${head}，工作中，当前净工时 ${formatHours(cell.hours)}`;
    case DAY_STATUS.PENDING:
      return `${head}，今天，尚未打卡`;
    case DAY_STATUS.MISSING:
      return `${head}，未记录`;
    case DAY_STATUS.MISSING_OUT:
      return `${head}，缺少下班卡`;
    case DAY_STATUS.REST:
      return `${head}，休息日`;
    case DAY_STATUS.PRE:
      return `${head}，未纳入核算`;
    case DAY_STATUS.FUTURE:
      return `${head}，未来日期`;
    default:
      return `${head}，时间有误`;
  }
}

/* Today card --------------------------------------------------------------- */

function todayStatusText(info) {
  switch (info.status) {
    case DAY_STATUS.PENDING:
      return "尚未打卡";
    case DAY_STATUS.WORKING:
      return "工作中";
    case DAY_STATUS.DONE:
      return "今日已完成";
    case DAY_STATUS.LEAVE:
      return "今日请假";
    case DAY_STATUS.REST:
      return "今日休息";
    case DAY_STATUS.MISSING_OUT:
      return "缺少下班卡";
    case DAY_STATUS.INVALID:
      return "记录有误";
    default:
      return "尚未打卡";
  }
}

function todayStatusTone(info) {
  switch (info.status) {
    case DAY_STATUS.WORKING:
      return "working";
    case DAY_STATUS.DONE:
      return "done";
    case DAY_STATUS.LEAVE:
      return "leave";
    case DAY_STATUS.INVALID:
      return "bad";
    case DAY_STATUS.REST:
      return "rest";
    default:
      return "idle";
  }
}

function todayHint(info) {
  if (info.status === DAY_STATUS.PENDING) {
    const nowMinutes = minutesOfDay(state.now);
    const start = timeToMinutes(CLOCK_IN_START);
    const end = timeToMinutes(CLOCK_IN_END);
    if (nowMinutes < start) {
      return `距 ${CLOCK_IN_START} 上班打卡窗口还有 ${Math.ceil(start - nowMinutes)} 分钟。`;
    }
    if (nowMinutes < end) {
      return `现在可以在 ${CLOCK_IN_START}–${CLOCK_IN_END} 窗口内打卡。`;
    }
    return `已过 ${CLOCK_IN_START}–${CLOCK_IN_END} 上班窗口，可手动补记。`;
  }
  if (info.status === DAY_STATUS.WORKING) {
    return `已于 ${info.record.checkIn} 上班 · 预计 ${info.expectedOut} 可下班。`;
  }
  if (info.status === DAY_STATUS.DONE) {
    return `已于 ${info.record.checkIn} 上班、${info.record.checkOut} 下班。`;
  }
  if (info.status === DAY_STATUS.LEAVE) {
    return "今天请假 · 已计入 8.5h，无需打卡。";
  }
  if (info.status === DAY_STATUS.REST) {
    return "今天休息日 · 可补记加班，不计入目标工作日。";
  }
  if (info.status === DAY_STATUS.INVALID) {
    return "记录时间无效，点击右上角编辑修正。";
  }
  if (info.status === DAY_STATUS.MISSING_OUT) {
    return "缺少下班卡，可在记录日历中补记。";
  }
  return "";
}

function todayActionsMarkup(info) {
  const today = info.today;
  const editButton = (label, iconName = "edit") =>
    `<button type="button" class="btn ghost" data-action="edit-day" data-date="${today}">${icon(iconName)}<span>${label}</span></button>`;

  switch (info.status) {
    case DAY_STATUS.PENDING: {
      const actions = [];
      if (info.windowOpen) {
        actions.push(
          `<button type="button" class="btn primary punch-btn" data-action="punch-in">${icon("login")}<span>上班打卡</span></button>`,
        );
      }
      actions.push(editButton("手动补记"));
      return actions.join("");
    }
    case DAY_STATUS.WORKING:
      return `<button type="button" class="btn primary punch-btn" data-action="punch-out">${icon("logout")}<span>下班打卡</span></button>`;
    case DAY_STATUS.DONE:
      return editButton("编辑今日记录");
    case DAY_STATUS.REST:
      return editButton("记录加班", "plus");
    case DAY_STATUS.INVALID:
      return editButton("修正记录");
    case DAY_STATUS.MISSING_OUT:
      return editButton("补下班卡");
    default:
      return "";
  }
}

function renderTodayActions(info) {
  state.todayActionSig = `${info.status}|${info.windowOpen}|${info.isWorkday}`;
  const actions = $("today-actions");
  if (actions) actions.innerHTML = todayActionsMarkup(info);
}

function renderToday() {
  const info = getTodayInfo(state.data, state.now);
  const today = info.today;
  const showStop =
    info.canStopToday &&
    (info.status === DAY_STATUS.PENDING || info.status === DAY_STATUS.WORKING);
  const record = info.record;

  $("card-today").innerHTML = `
    <header class="card-head">
      <div class="head-copy">
        <p class="eyebrow">TODAY</p>
        <h2 class="card-title">今日打卡</h2>
      </div>
      <div class="head-tools">
        <span class="chip mono" id="today-weekday-chip">${weekdayText(today)}</span>
        <button type="button" class="icon-btn tiny" data-action="edit-day" data-date="${today}" aria-label="编辑今日记录" title="编辑今日记录">${icon("edit")}</button>
      </div>
    </header>

    <div class="clock-plate">
      <span class="clock-glow" aria-hidden="true"></span>
      <div class="clock" aria-hidden="true">
        <span class="clock-hm" id="clock-hm">--:--</span><span class="clock-colon" id="clock-colon">:</span><span class="clock-sec" id="clock-sec">--</span>
      </div>
      <p class="clock-date" id="today-date-line">${formatDateLine(today)}</p>
      <div class="status-row">
        <span class="status-pill" id="today-status-pill" data-tone="idle"><span class="status-dot"></span><span id="today-status-text">尚未打卡</span></span>
        <span class="window-note" id="today-window-note">窗口 ${CLOCK_IN_START}–${CLOCK_IN_END}</span>
      </div>
      <p class="today-hint" id="today-hint" aria-live="polite"></p>
    </div>

    <div class="stop-banner" id="today-stop-banner"${showStop ? "" : " hidden"}>
      <span class="stop-icon" aria-hidden="true">${icon("sparkles")}</span>
      <div><strong>今天可以收工了</strong><span>本月累计已达标，不必继续打卡工作。</span></div>
    </div>

    <div class="today-actions" id="today-actions"></div>

    <div class="stat-row">
      <div class="stat"><span class="stat-label">上班</span><strong id="today-in">—</strong></div>
      <div class="stat"><span class="stat-label">下班</span><strong id="today-out">—</strong></div>
      <div class="stat stat-accent"><span class="stat-label">净工时</span><strong id="today-net">0.00h</strong></div>
    </div>

    <div class="day-progress">
      <div class="day-progress-head"><span>今日净工时</span><span class="mono" id="today-progress-label">0.00 / 8.50h</span></div>
      <div class="progress-track"><i id="today-progress-fill"></i></div>
    </div>

    <div class="today-foot">
      <p class="rule-note"><span class="rule-dot" aria-hidden="true"></span>休息时段 <strong>不计入</strong><span>12:00–13:30 · 17:30–18:00</span></p>
      <button type="button" class="btn ghost leave-btn" id="leave-toggle" data-action="toggle-leave" aria-pressed="${info.status === DAY_STATUS.LEAVE}">${icon("umbrella")}<span>今日请假</span></button>
    </div>
  `;

  renderTodayActions(info);
  // If a record exists with only a check-in, the live timer below owns the value.
  if (record?.leave) {
    $("today-in").textContent = "请假";
  }
}

function formatDateLine(key) {
  const date = parseDateKey(key);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 · ${weekdayName(key)}`;
}

/* Month card --------------------------------------------------------------- */

function monthBadge(stats) {
  if (!stats.tracked || stats.targetHours <= 0) return { tone: "neutral", text: "未开始" };
  return stats.enough
    ? { tone: "good", text: "已达标" }
    : { tone: "warn", text: "进行中" };
}

function monthCallout(stats, info) {
  if (!stats.tracked || stats.targetHours <= 0) {
    return {
      tone: "neutral",
      title: "本月尚未开始",
      text:
        stats.isCurrent && !isWorkdayKey(stats.today)
          ? "今天休息日，工作日开始后自动核算。"
          : stats.isCurrent
            ? "今天开始记录后自动核算。"
            : "这个月没有可核算的工作日。",
    };
  }

  if (stats.enough) {
    const canStopNow =
      stats.isCurrent &&
      info.canStopToday &&
      (info.status === DAY_STATUS.PENDING || info.status === DAY_STATUS.WORKING);
    if (canStopNow) {
      return {
        tone: "good",
        title: "今天可以收工了",
        text: "本月累计已达每日 8.5h 目标，不必继续打卡工作。",
      };
    }
    return {
      tone: "good",
      title: "本月已达标",
      text: `累计 ${formatHours(stats.creditedHours)} / 目标 ${formatHours(stats.targetHours)}。`,
    };
  }

  return {
    tone: "warn",
    title: `还差 ${formatHours(Math.max(0, stats.targetHours - stats.creditedHours))}`,
    text: `本月累计 ${formatHours(stats.creditedHours)} / 目标 ${formatHours(stats.targetHours)}。`,
  };
}

function monthNote(stats) {
  if (!stats.tracked) return "本月没有纳入核算的记录。";
  const suffix = stats.isCurrent ? ` · 剩余 ${stats.remainingWorkdays} 个工作日` : "";
  return `核算自 ${shortDate(stats.startKey)} · 已计 ${stats.elapsedWorkdays} 个工作日${suffix}`;
}

function ringTicksMarkup() {
  let ticks = "";
  for (let i = 0; i < 60; i += 1) {
    const major = i % 5 === 0;
    ticks += `<line class="ring-tick${major ? " is-major" : ""}" x1="110" y1="${major ? 5 : 8}" x2="110" y2="12" transform="rotate(${i * 6} 110 110)"/>`;
  }
  return ticks;
}


const BAR_MAX_HOURS = 12;

function barHeightPercent(status, hours) {
  if (status === DAY_STATUS.LEAVE) return (DAILY_TARGET_HOURS / BAR_MAX_HOURS) * 100;
  if (status === DAY_STATUS.DONE || status === DAY_STATUS.WORKING) {
    return Math.min(100, (hours / BAR_MAX_HOURS) * 100);
  }
  if (
    status === DAY_STATUS.MISSING ||
    status === DAY_STATUS.MISSING_OUT ||
    status === DAY_STATUS.INVALID
  ) {
    return 6;
  }
  return 0;
}

function monthBarsMarkup(stats, calendar) {
  if (!stats.startKey) return "";
  const cells = calendar.cells.filter(
    (cell) => !cell.empty && cell.isWorkday && cell.key >= stats.startKey,
  );
  if (!cells.length) return "";

  const bars = cells
    .map(
      (cell) =>
        `<span class="bar-col status-${cell.status}" data-bar="${cell.key}" title="${state.viewMonth + 1}月${cell.day}日 ${cell.weekdayName} · ${calendarLabel(cell) || "待打卡"}" aria-hidden="true"><i class="bar-fill" style="height:${barHeightPercent(cell.status, cell.hours).toFixed(1)}%"></i></span>`,
    )
    .join("");

  const labels = cells
    .map((cell, index) => {
      const show =
        index === 0 ||
        index === cells.length - 1 ||
        cell.day % 5 === 0;
      return `<span class="bar-label">${show ? cell.day : ""}</span>`;
    })
    .join("");

  return `
    <div class="month-bars" role="img" aria-label="本月每日净工时条形图，目标每天 8.5 小时">
      <div class="bars-head">
        <span>每日净工时</span>
        <span class="mono">8.5h 基准</span>
      </div>
      <div class="bars-plot">
        <span class="bars-target" aria-hidden="true"></span>
        <div class="bars">${bars}</div>
      </div>
      <div class="bars-axis" aria-hidden="true">${labels}</div>
    </div>`;
}

function renderMonth() {
  const stats = getMonthStats(state.data, state.viewYear, state.viewMonth, state.now);
  const info = getTodayInfo(state.data, state.now);
  const calendar = buildCalendar(state.data, state.viewYear, state.viewMonth, state.now);
  const badge = monthBadge(stats);
  const callout = monthCallout(stats, info);
  const pct =
    stats.targetHours > 0
      ? Math.round((stats.creditedHours / stats.targetHours) * 100)
      : null;
  const offset =
    stats.targetHours > 0
      ? RING_CIRCUMFERENCE * (1 - Math.min(1, stats.creditedHours / stats.targetHours))
      : RING_CIRCUMFERENCE;
  const caption = stats.targetHours > 0
    ? stats.isCurrent
      ? "截至今日"
      : "全月"
    : "未核算";

  $("card-month").innerHTML = `
    <header class="card-head">
      <div class="head-copy">
        <p class="eyebrow">MONTHLY · <span id="month-eyebrow">${monthLabel(state.viewYear, state.viewMonth)}</span></p>
        <h2 class="card-title">月度工时</h2>
      </div>
      <span class="badge" id="month-badge" data-tone="${badge.tone}">${badge.text}</span>
    </header>

    <div class="month-main">
      <div class="ring">
        <svg viewBox="0 0 220 220" aria-hidden="true">
          <defs>
            <linearGradient id="ring-grad-active" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" style="stop-color: var(--orange)"></stop>
              <stop offset="100%" style="stop-color: var(--gold)"></stop>
            </linearGradient>
            <linearGradient id="ring-grad-done" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" style="stop-color: var(--teal)"></stop>
              <stop offset="100%" style="stop-color: var(--cobalt)"></stop>
            </linearGradient>
          </defs>
          <g class="ring-ticks">${ringTicksMarkup()}</g>
          <g transform="rotate(-90 110 110)">
            <circle class="ring-track" cx="110" cy="110" r="${RING_RADIUS}"></circle>
            <circle class="ring-progress" id="ring-progress" cx="110" cy="110" r="${RING_RADIUS}" stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" stroke="url(#ring-grad-${stats.enough ? "done" : "active"})"></circle>
          </g>
        </svg>
        <div class="ring-center">
          <strong id="ring-percent">${pct === null ? "—" : `${pct}%`}</strong>
          <span id="ring-caption">${caption}</span>
        </div>
      </div>

      <div class="month-stats">
        <div class="mstat"><span>累计净工时</span><strong id="m-credited">${stats.tracked ? formatHours(stats.creditedHours) : "—"}</strong></div>
        <div class="mstat"><span>目标</span><strong id="m-target">${stats.targetHours > 0 ? formatHours(stats.targetHours) : "—"}</strong></div>
        <div class="mstat"><span>日均</span><strong id="m-average">${stats.average === null ? "—" : formatHours(stats.average)}</strong></div>
        <div class="mstat"><span>差额</span><strong id="m-delta">${stats.targetHours > 0 ? formatSignedHours(stats.aheadHours) : "—"}</strong></div>
      </div>
    </div>

    ${monthBarsMarkup(stats, calendar)}

    <div class="callout" id="month-callout" data-tone="${callout.tone}">
      <span class="callout-icon" aria-hidden="true">${icon("sparkles")}</span>
      <div class="callout-copy"><strong id="callout-title">${callout.title}</strong><span id="callout-text">${callout.text}</span></div>
    </div>

    <p class="month-note" id="month-note">${monthNote(stats)}</p>
  `;

  updateMonthLive(stats, info);
}

function updateMonthLive(stats, info) {
  const badge = monthBadge(stats);
  const callout = monthCallout(stats, info);
  const badgeEl = $("month-badge");
  if (!badgeEl) return;

  badgeEl.textContent = badge.text;
  badgeEl.dataset.tone = badge.tone;

  const pctEl = $("ring-percent");
  const captionEl = $("ring-caption");
  const progressEl = $("ring-progress");
  const offset =
    stats.targetHours > 0
      ? RING_CIRCUMFERENCE * (1 - Math.min(1, stats.creditedHours / stats.targetHours))
      : RING_CIRCUMFERENCE;

  if (pctEl) {
    pctEl.textContent =
      stats.targetHours > 0
        ? `${Math.round((stats.creditedHours / stats.targetHours) * 100)}%`
        : "—";
  }
  if (captionEl) {
    captionEl.textContent =
      stats.targetHours > 0 ? (stats.isCurrent ? "截至今日" : "全月") : "未核算";
  }
  if (progressEl) {
    progressEl.style.strokeDashoffset = String(offset);
    progressEl.setAttribute(
      "stroke",
      `url(#ring-grad-${stats.enough ? "done" : "active"})`,
    );
  }

  const creditedEl = $("m-credited");
  const targetEl = $("m-target");
  const averageEl = $("m-average");
  const deltaEl = $("m-delta");
  if (creditedEl) creditedEl.textContent = stats.tracked ? formatHours(stats.creditedHours) : "—";
  if (targetEl) targetEl.textContent = stats.targetHours > 0 ? formatHours(stats.targetHours) : "—";
  if (averageEl) averageEl.textContent = stats.average === null ? "—" : formatHours(stats.average);
  if (deltaEl) deltaEl.textContent = stats.targetHours > 0 ? formatSignedHours(stats.aheadHours) : "—";

  const calloutEl = $("month-callout");
  const titleEl = $("callout-title");
  const textEl = $("callout-text");
  if (calloutEl) calloutEl.dataset.tone = callout.tone;
  if (titleEl) titleEl.textContent = callout.title;
  if (textEl) textEl.textContent = callout.text;

  const noteEl = $("month-note");
  if (noteEl) noteEl.textContent = monthNote(stats);

  if (stats.isCurrent) {
    const todayFill = document.querySelector(`.month-bars [data-bar="${info.today}"] .bar-fill`);
    if (todayFill) todayFill.style.height = `${barHeightPercent(info.status, info.netToday).toFixed(1)}%`;
  }

  $("card-month")?.classList.toggle("is-complete", Boolean(stats.enough));
}

/* Calendar ----------------------------------------------------------------- */

function renderCalendar(animate = false) {
  const now = state.now;
  const calendar = buildCalendar(state.data, state.viewYear, state.viewMonth, now);
  const isCurrentView =
    state.viewYear === now.getFullYear() && state.viewMonth === now.getMonth();

  const weekdays = WEEKDAY_NAMES_MONDAY_FIRST.map(
    (name, index) =>
      `<span class="cal-weekday${index >= 5 ? " is-weekend" : ""}">${name.slice(1)}</span>`,
  ).join("");

  const cells = calendar.cells
    .map((cell, index) => {
      if (cell.empty) {
        return `<span class="cal-cell is-empty" aria-hidden="true"></span>`;
      }
      const classes = [
        "cal-cell",
        `status-${cell.status}`,
        cell.isToday ? "is-today" : "",
        cell.isFuture ? "is-future" : "",
        !cell.isWorkday ? "is-weekend" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const progress =
        cell.status === DAY_STATUS.LEAVE
          ? 100
          : cell.isFuture
            ? 0
            : Math.min(100, (cell.hours / DAILY_TARGET_HOURS) * 100);
      const disabled = cell.isFuture ? " disabled" : "";
      return `
        <button type="button" class="${classes}" data-action="open-day" data-date="${cell.key}" aria-label="${calendarAria(cell)}"${disabled} style="--i:${index}">
          <span class="cal-day">${cell.day}</span>
          <span class="cal-bottom">
            <span class="cal-label">${calendarLabel(cell)}</span>
            <span class="cal-progress" aria-hidden="true"><i style="width:${progress.toFixed(1)}%"></i></span>
          </span>
        </button>`;
    })
    .join("");

  $("card-calendar").innerHTML = `
    <header class="card-head cal-head">
      <div class="head-copy">
        <p class="eyebrow">CALENDAR</p>
        <h2 class="card-title">记录日历</h2>
      </div>
      <div class="cal-nav">
        <button type="button" class="icon-btn sm" data-action="month-prev" aria-label="上个月">${icon("chevron-left")}</button>
        <span class="cal-month mono" id="cal-month-title">${monthLabel(state.viewYear, state.viewMonth)}</span>
        <button type="button" class="icon-btn sm" data-action="month-next" aria-label="下个月"${isCurrentView ? " disabled" : ""}>${icon("chevron-right")}</button>
        ${isCurrentView ? "" : `<button type="button" class="chip-btn" data-action="go-today">回到本月</button>`}
      </div>
    </header>
    <div class="cal-weekdays">${weekdays}</div>
    <div class="calendar-grid${animate ? " is-animating" : ""}">${cells}</div>
    <div class="cal-legend">
      <span class="legend-item legend-done">完成</span>
      <span class="legend-item legend-leave">请假</span>
      <span class="legend-item legend-missing">缺卡</span>
      <span class="legend-item legend-today">今天</span>
    </div>
  `;
}

/* Recent records ----------------------------------------------------------- */

function recentRowMarkup(record, { today, accountingStart, now }) {
  const key = record.date;
  const date = parseDateKey(key);
  const hours = recordCredit(record, { now, today });
  const status = dayStatus(record, key, { today, accountingStart });

  let times = "";
  let sub = "";
  let net = "";
  let tone = "idle";

  if (record.leave) {
    times = "请假";
    sub = "无需打卡 · 计入 8.5h";
    net = formatHours(DAILY_TARGET_HOURS);
    tone = "leave";
  } else if (status === DAY_STATUS.DONE) {
    times = `${record.checkIn} – ${record.checkOut}`;
    sub = "已完成";
    net = formatHours(hours);
    tone = "done";
  } else if (status === DAY_STATUS.WORKING) {
    times = `${record.checkIn} – 进行中`;
    sub = "工作中";
    net = formatHours(hours);
    tone = "working";
  } else if (status === DAY_STATUS.MISSING_OUT) {
    times = `${record.checkIn} – —`;
    sub = "缺下班卡";
    net = "—";
    tone = "missing";
  } else if (status === DAY_STATUS.INVALID) {
    times = "时间有误";
    sub = "请编辑修正";
    net = "—";
    tone = "missing";
  } else {
    times = "—";
    sub = "未完成";
    net = formatHours(hours);
  }

  return `
    <button type="button" class="record-row" data-action="open-day" data-date="${key}" data-tone="${tone}">
      <span class="rec-date"><strong>${date.getDate()}</strong><span>${weekdayName(key)}</span></span>
      <span class="rec-main"><span class="rec-times">${times}</span><span class="rec-sub">${sub}</span></span>
      <span class="rec-net">${net}</span>
    </button>`;
}

function renderRecent() {
  const stats = getMonthStats(state.data, state.viewYear, state.viewMonth, state.now);
  const today = todayKey(state.now);
  const records = stats.records
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5);

  $("card-records").innerHTML = `
    <header class="card-head">
      <div class="head-copy">
        <p class="eyebrow">RECENT</p>
        <h2 class="card-title">近期记录</h2>
      </div>
      <span class="chip mono">${stats.records.length} 条</span>
    </header>
    ${
      records.length
        ? `<div class="recent-list">${records
            .map((record) =>
              recentRowMarkup(record, {
                today,
                accountingStart: stats.startKey,
                now: state.now,
              }),
            )
            .join("")}</div>`
        : `<div class="empty-state">
            <div class="empty-orb" aria-hidden="true">${icon("sparkles")}</div>
            <p>这个月还没有记录</p>
            <span>点击日历里的日期可以补记，今天也可以直接打卡。</span>
          </div>`
    }
  `;
}

/* Live updates ------------------------------------------------------------- */

function updateClock(now) {
  const hm = $("clock-hm");
  const sec = $("clock-sec");
  if (hm) hm.textContent = formatClock(now);
  if (sec) sec.textContent = pad2(now.getSeconds());
}

function updateTodayLive(info) {
  if (!$("today-date-line")) return;

  updateClock(state.now);

  const dateLine = $("today-date-line");
  if (dateLine) dateLine.textContent = formatDateLine(info.today);

  const weekdayChip = $("today-weekday-chip");
  if (weekdayChip) weekdayChip.textContent = weekdayText(info.today);

  const statusText = $("today-status-text");
  const statusPill = $("today-status-pill");
  if (statusText) statusText.textContent = todayStatusText(info);
  if (statusPill) statusPill.dataset.tone = todayStatusTone(info);

  const hint = $("today-hint");
  if (hint) hint.textContent = todayHint(info);

  const windowNote = $("today-window-note");
  if (windowNote) windowNote.hidden = info.status !== DAY_STATUS.PENDING;

  const record = info.record;
  const inEl = $("today-in");
  const outEl = $("today-out");
  const netEl = $("today-net");
  if (inEl) inEl.textContent = record?.leave ? "请假" : record?.checkIn ?? "—";
  if (outEl) outEl.textContent = record?.leave ? "—" : record?.checkOut ?? "—";
  if (netEl) netEl.textContent = formatHours(info.netToday);

  const progressLabel = $("today-progress-label");
  const progressFill = $("today-progress-fill");
  if (progressLabel) {
    progressLabel.textContent = `${formatHours(info.netToday)} / ${formatHours(info.targetToday)}`;
  }
  if (progressFill) {
    progressFill.style.width = `${Math.min(100, (info.netToday / info.targetToday) * 100)}%`;
  }

  const stopBanner = $("today-stop-banner");
  if (stopBanner) {
    stopBanner.hidden = !(
      info.canStopToday &&
      (info.status === DAY_STATUS.PENDING || info.status === DAY_STATUS.WORKING)
    );
  }

  const leaveBtn = $("leave-toggle");
  if (leaveBtn) {
    leaveBtn.hidden = !info.isWorkday;
    leaveBtn.setAttribute("aria-pressed", String(info.status === DAY_STATUS.LEAVE));
    leaveBtn.innerHTML = `${icon("umbrella")}<span>${info.status === DAY_STATUS.LEAVE ? "取消请假" : "今日请假"}</span>`;
  }

  const signature = `${info.status}|${info.windowOpen}|${info.isWorkday}`;
  if (signature !== state.todayActionSig) {
    renderTodayActions(info);
  }
}

function refreshLive({ celebrate = true } = {}) {
  const now = new Date();
  const previousToday = todayKey(state.now);
  const nextToday = todayKey(now);

  if (nextToday !== previousToday) {
    const previousWasCurrent =
      state.viewYear === state.now.getFullYear() && state.viewMonth === state.now.getMonth();
    state.now = now;
    if (previousWasCurrent) {
      state.viewYear = now.getFullYear();
      state.viewMonth = now.getMonth();
    }
    renderAll({ celebrate, animateCalendar: false });
    return;
  }

  state.now = now;
  const info = getTodayInfo(state.data, now);
  updateTodayLive(info);

  const viewStats = getMonthStats(state.data, state.viewYear, state.viewMonth, now);
  updateMonthLive(viewStats, info);

  const dialogOpen = Boolean(document.querySelector("dialog[open]"));
  if (state.lastCanStop === null) {
    state.lastCanStop = info.canStopToday;
  } else if (!dialogOpen) {
    if (info.canStopToday && !state.lastCanStop && celebrate) {
      state.lastCanStop = true;
      celebrateTarget(info);
    } else {
      state.lastCanStop = info.canStopToday;
    }
  }
}

function renderAll({ celebrate = true, animateCalendar = false } = {}) {
  state.now = new Date();
  renderToday();
  renderMonth();
  renderCalendar(animateCalendar);
  renderRecent();
  refreshLive({ celebrate });
}

function renderMonthView(animateCalendar = false) {
  renderMonth();
  renderCalendar(animateCalendar);
  renderRecent();
  refreshLive({ celebrate: false });
}

/* Data commits ------------------------------------------------------------- */

function commit(nextData, { celebrate = true } = {}) {
  try {
    saveData(nextData);
  } catch {
    showToast("保存失败：无法写入本地存储。", { tone: "danger" });
    return false;
  }
  state.data = nextData;
  renderAll({ celebrate });
  markLocalDataDirty();
  return true;
}


/* Cloud sync --------------------------------------------------------------- */

function formatSyncTimestamp(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function syncStatusLabel() {
  if (!state.syncConfig) return "未配置";
  switch (state.syncStatus) {
    case "syncing":
      return "同步中…";
    case "synced": {
      const when = formatSyncTimestamp(state.syncConfig.lastSyncedAt);
      return when ? `已同步 · ${when}` : "已同步";
    }
    case "error":
      return "同步失败";
    case "conflict":
      return "需要处理冲突";
    case "offline":
      return "离线 · 待同步";
    default:
      return "等待同步";
  }
}

function updateSyncUi() {
  const config = state.syncConfig;
  const status = config ? state.syncStatus : "unconfigured";
  const row = $("sync-row");
  if (row) {
    row.dataset.state = status;
    row.title = status === "error" || status === "conflict" ? state.syncError || "" : "";
  }
  const statusText = $("sync-status-text");
  if (statusText) statusText.textContent = syncStatusLabel();
  const manage = $("sync-manage");
  if (manage) {
    const conflict = state.syncStatus === "conflict" && Boolean(state.syncPending);
    manage.dataset.action = conflict ? "sync-resolve" : "sync-settings";
    manage.textContent = conflict ? "处理" : config ? "设置" : "配置";
  }
  const reset = $("reset-data");
  if (reset) reset.textContent = config ? "清空本机与云端数据" : "清空本机数据";
  const dialogStatus = $("sync-dialog-status");
  if (dialogStatus) dialogStatus.dataset.state = status;
  const dialogStatusText = $("sync-dialog-status-text");
  if (dialogStatusText) dialogStatusText.textContent = syncStatusLabel();
}

function setSyncFormError(message) {
  const el = $("sync-error");
  if (el) el.textContent = message || "";
}

function openSyncSettings() {
  const config = loadSyncConfig();
  state.syncConfig = config;
  if (!config) state.syncStatus = "unconfigured";
  $("sync-worker-url").value = config?.workerUrl ?? "";
  $("sync-key").value = config?.syncKey ?? "";
  $("sync-passphrase").value = "";
  $("sync-passphrase-confirm").value = "";
  $("sync-passphrase-fields").hidden = Boolean(config);
  $("sync-disconnect").hidden = !config;
  $("sync-save").textContent = config ? "保存并同步" : "启用云同步";
  $("sync-hint").textContent = config
    ? "端到端加密已启用，加密口令只保存在本机。当前版本不支持在界面更换口令。"
    : "加密口令只保存在本机，Worker 和 GitHub 看不到明文。忘记口令后云端数据无法恢复。";
  setSyncFormError(state.syncError || "");
  updateSyncUi();
  showModal($("sync-dialog"));
}

function saveSyncForm() {
  const previous = loadSyncConfig();
  let workerUrl;
  try {
    workerUrl = normalizeWorkerBase($("sync-worker-url").value);
  } catch (error) {
    setSyncFormError(error.message);
    return;
  }
  const syncKey = $("sync-key").value.trim();
  if (!syncKey) {
    setSyncFormError("请填写同步访问密钥。");
    return;
  }

  let passphrase;
  if (previous) {
    passphrase = previous.passphrase;
  } else {
    passphrase = $("sync-passphrase").value;
    if (passphrase.length < 8) {
      setSyncFormError("加密口令至少需要 8 位。");
      return;
    }
    if (passphrase !== $("sync-passphrase-confirm").value) {
      setSyncFormError("两次输入的加密口令不一致。");
      return;
    }
  }

  const connectionChanged =
    !previous || previous.workerUrl !== workerUrl || previous.syncKey !== syncKey;
  const next = {
    version: 1,
    workerUrl,
    syncKey,
    passphrase,
    lastSha: connectionChanged ? null : previous.lastSha,
    lastSyncedAt: connectionChanged ? null : previous.lastSyncedAt,
    dirty: connectionChanged ? recordCount(state.data) > 0 : previous.dirty,
  };

  try {
    saveSyncConfig(next);
  } catch {
    setSyncFormError("无法写入本机同步配置。");
    return;
  }
  state.syncConfig = next;
  state.syncStatus = "idle";
  state.syncError = "";
  state.syncPending = null;
  state.syncGeneration += 1;
  state.syncAgain = false;
  closeDialog("sync-dialog");
  updateSyncUi();
  syncNow({ manual: true });
}

async function disconnectSync() {
  const ok = await confirmAction({
    title: "断开云同步？",
    message: "本机数据会保留，云端加密数据也会保留；之后可以重新连接。",
    confirmLabel: "断开",
    tone: "danger",
  });
  if (!ok) return;

  clearSyncConfig();
  state.syncConfig = null;
  state.syncStatus = "unconfigured";
  state.syncError = "";
  state.syncPending = null;
  state.syncGeneration += 1;
  state.syncAgain = false;
  if (state.syncTimer) {
    clearTimeout(state.syncTimer);
    state.syncTimer = null;
  }
  closeDialog("sync-dialog");
  updateSyncUi();
  showToast("已断开云同步，本机与云端数据均保留。", { tone: "info", iconName: "cloud" });
}

function markLocalDataDirty() {
  const config = loadSyncConfig();
  if (!config) {
    if (state.syncConfig) {
      state.syncConfig = null;
      state.syncStatus = "unconfigured";
      updateSyncUi();
    }
    return;
  }
  if (!config.dirty) {
    config.dirty = true;
    try {
      saveSyncConfig(config);
    } catch {
      state.syncError = "无法记录待同步状态。";
      updateSyncUi();
      return;
    }
  }
  state.syncConfig = config;
  if (state.syncPending) {
    state.syncStatus = "conflict";
  } else {
    if (!state.syncBusy) state.syncStatus = "idle";
    state.syncError = "";
  }
  updateSyncUi();
  if (!state.syncPending) scheduleSync();
}

function scheduleSync(delay = 450) {
  const config = loadSyncConfig();
  if (!config) return;
  if (state.syncPending) return;
  if (!navigator.onLine) {
    if (state.syncStatus !== "conflict") {
      state.syncStatus = "offline";
      updateSyncUi();
    }
    return;
  }
  if (state.syncTimer) clearTimeout(state.syncTimer);
  state.syncTimer = window.setTimeout(() => {
    state.syncTimer = null;
    syncNow();
  }, delay);
}

function describeSyncError(error) {
  if (error instanceof SyncRequestError) {
    switch (error.code) {
      case "unauthorized":
        return "同步访问密钥不正确。";
      case "origin_not_allowed":
        return "Worker 拒绝了当前网页来源。";
      case "network":
        return "无法连接同步服务。";
      case "timeout":
        return "连接同步服务超时。";
      case "not_found":
        return "Worker 地址或数据仓库不存在。";
      case "not_configured":
        return "Worker 尚未配置必要的环境变量。";
      case "conflict":
        return "云端数据在同步过程中发生变化。";
      case "github_read_failed":
      case "github_write_failed":
      case "github_unreachable":
      case "github_timeout":
        return "Worker 访问 GitHub 失败，请检查 fine-grained PAT 和仓库权限。";
      case "invalid_envelope":
      case "invalid_body":
        return "同步数据被 Worker 拒绝。";
      case "payload_too_large":
        return "同步数据超过 Worker 的大小限制。";
      default:
        if (error.status === 401) return "同步访问密钥不正确。";
        if (error.status === 403) return "Worker 拒绝了当前请求。";
        if (error.status === 404) return "Worker 地址或数据仓库不存在。";
        if (error.status === 409) return "云端数据在同步过程中发生变化。";
        if (error.status === 413) return "同步数据超过 Worker 的大小限制。";
        if (error.status >= 500) return "同步服务暂时不可用。";
        return error.message || "同步服务返回错误。";
    }
  }
  if (error instanceof Error) return error.message;
  return "同步失败。";
}

function applyRemoteData(remoteData, remoteSha) {
  try {
    saveData(remoteData);
  } catch {
    state.syncStatus = "error";
    state.syncError = "无法写入本机存储。";
    updateSyncUi();
    showToast("无法写入云端数据：本机存储失败。", { tone: "danger" });
    return false;
  }
  state.data = remoteData;
  const latest = loadSyncConfig();
  if (latest) {
    latest.lastSha = remoteSha ?? null;
    latest.lastSyncedAt = new Date().toISOString();
    latest.dirty = false;
    try {
      saveSyncConfig(latest);
    } catch {
      // The data is already on this device; next sync will re-check.
    }
    state.syncConfig = latest;
    state.syncStatus = "synced";
  } else {
    state.syncConfig = null;
    state.syncStatus = "unconfigured";
  }
  state.syncPending = null;
  state.syncError = "";
  closeDialog("sync-dialog");
  closeDialog("sync-conflict-dialog");
  renderAll({ celebrate: false });
  updateSyncUi();
  showToast(`已使用云端数据 · ${recordCount(remoteData)} 天。`, {
    tone: "success",
    iconName: "cloud",
  });
  return true;
}

function presentSyncConflict() {
  if (!state.syncPending) return;
  if ($("sync-dialog")?.open) closeDialog("sync-dialog");
  $("sync-conflict-message").textContent =
    "本机与云端都有尚未同步的修改。选择前不会覆盖任何一方。";
  $("sync-conflict-detail").textContent =
    `本机 ${recordCount(state.data)} 天 · 云端 ${recordCount(state.syncPending.remoteData || {})} 天`;
  if (!$("sync-conflict-dialog").open) showModal($("sync-conflict-dialog"));
}

function resolveSyncWithRemote() {
  const pending = state.syncPending;
  if (!pending) {
    closeDialog("sync-conflict-dialog");
    return;
  }
  applyRemoteData(pending.remoteData, pending.remoteSha);
}

async function resolveSyncWithLocal() {
  const pending = state.syncPending;
  if (!pending) {
    closeDialog("sync-conflict-dialog");
    return;
  }
  const config = loadSyncConfig();
  if (!config) {
    state.syncPending = null;
    closeDialog("sync-conflict-dialog");
    updateSyncUi();
    return;
  }
  config.lastSha = pending.remoteSha ?? null;
  config.dirty = true;
  try {
    saveSyncConfig(config);
  } catch {
    showToast("无法写入本机同步状态。", { tone: "danger" });
    return;
  }
  state.syncConfig = config;
  state.syncPending = null;
  state.syncStatus = "idle";
  state.syncError = "";
  closeDialog("sync-conflict-dialog");
  updateSyncUi();
  await syncNow({ manual: true });
}

function dismissSyncConflict() {
  closeDialog("sync-conflict-dialog");
  if (state.syncPending) state.syncStatus = "conflict";
  updateSyncUi();
}

async function syncNow({ manual = false } = {}) {
  if (state.syncTimer) {
    clearTimeout(state.syncTimer);
    state.syncTimer = null;
  }
  if (state.syncBusy) {
    state.syncAgain = true;
    return;
  }

  let config = loadSyncConfig();
  if (!config) {
    state.syncConfig = null;
    state.syncStatus = "unconfigured";
    state.syncError = "";
    updateSyncUi();
    return;
  }
  state.syncConfig = config;

  if (!navigator.onLine) {
    if (state.syncStatus !== "conflict") {
      state.syncStatus = "offline";
      updateSyncUi();
      if (manual) showToast("当前离线，连接网络后再同步。", { tone: "warning" });
    }
    return;
  }

  const generation = state.syncGeneration;
  state.syncBusy = true;
  state.syncAgain = false;
  state.syncStatus = "syncing";
  state.syncError = "";
  updateSyncUi();

  try {
    const localSnapshot = canonicalDataString(state.data);
    const remote = await fetchRemoteSync(config);
    if (generation !== state.syncGeneration) return;
    if (!remote || typeof remote !== "object") {
      throw new Error("同步服务返回了无效响应。");
    }
    if (remote.envelope && !remote.sha) {
      throw new Error("云端数据缺少版本信息。");
    }
    if (remote.sha && !remote.envelope) {
      throw new Error("云端数据响应不完整。");
    }
    const remoteData = remote.envelope
      ? await decryptSyncData(remote.envelope, config.passphrase)
      : null;
    if (generation !== state.syncGeneration) return;
    if (canonicalDataString(state.data) !== localSnapshot) {
      state.syncStatus = "idle";
      state.syncAgain = true;
      return;
    }

    const plan = planSync({
      local: state.data,
      remote: remoteData,
      remoteSha: remote.sha,
      lastSha: config.lastSha,
      dirty: config.dirty,
    });

    if (plan.action === "mark-synced") {
      config.lastSha = plan.sha ?? null;
      config.lastSyncedAt = new Date().toISOString();
      config.dirty = false;
      saveSyncConfig(config);
      state.syncConfig = config;
      state.syncPending = null;
      state.syncStatus = "synced";
      state.syncError = "";
      if (manual) showToast("云同步已完成。", { tone: "success", iconName: "cloud" });
      return;
    }

    if (plan.action === "adopt") {
      if (!remoteData) throw new Error("云端数据为空，无法恢复。");
      applyRemoteData(remoteData, remote.sha);
      return;
    }

    if (plan.action === "conflict") {
      state.syncPending = {
        remoteData,
        remoteSha: remote.sha ?? null,
        envelope: remote.envelope,
      };
      state.syncStatus = "conflict";
      state.syncError = "";
      if ($("sync-dialog")?.open) closeDialog("sync-dialog");
      updateSyncUi();
      presentSyncConflict();
      return;
    }

    const envelope = await encryptSyncData(
      state.data,
      config.passphrase,
      remote.envelope
        ? { salt: remote.envelope.salt, iterations: remote.envelope.iterations }
        : {},
    );
    if (generation !== state.syncGeneration) return;
    if (canonicalDataString(state.data) !== localSnapshot) {
      state.syncStatus = "idle";
      state.syncAgain = true;
      return;
    }

    let pushed;
    try {
      pushed = await pushRemoteSync(config, plan.baseSha, envelope);
    } catch (error) {
      if (
        error instanceof SyncRequestError &&
        (error.code === "conflict" || error.status === 409)
      ) {
        if (generation !== state.syncGeneration) return;
        state.syncStatus = "idle";
        state.syncAgain = true;
        return;
      }
      throw error;
    }
    if (generation !== state.syncGeneration) return;

    const latest = loadSyncConfig();
    if (!latest) {
      state.syncConfig = null;
      state.syncStatus = "unconfigured";
      return;
    }
    latest.lastSha = pushed.sha;
    latest.lastSyncedAt = new Date().toISOString();
    const stillSame = canonicalDataString(state.data) === localSnapshot;
    latest.dirty = !stillSame;
    saveSyncConfig(latest);
    state.syncConfig = latest;
    state.syncPending = null;
    state.syncError = "";
    if (!stillSame) {
      state.syncStatus = "idle";
      state.syncAgain = true;
      return;
    }
    state.syncStatus = "synced";
    if (manual) showToast("云同步已完成。", { tone: "success", iconName: "cloud" });
  } catch (error) {
    if (generation !== state.syncGeneration) return;
    const message = describeSyncError(error);
    state.syncStatus = "error";
    state.syncError = message;
    state.syncConfig = loadSyncConfig();
    if (manual) showToast(`云同步失败：${message}`, { tone: "danger" });
    if ($("sync-dialog")?.open) setSyncFormError(message);
  } finally {
    state.syncBusy = false;
    updateSyncUi();
    if (state.syncAgain) {
      state.syncAgain = false;
      scheduleSync(80);
    }
  }
}

function initCloudSync() {
  state.syncConfig = loadSyncConfig();
  state.syncStatus = state.syncConfig ? "idle" : "unconfigured";
  updateSyncUi();
  if (!state.syncConfig) return;
  if (navigator.onLine) scheduleSync(300);
  else {
    state.syncStatus = "offline";
    updateSyncUi();
  }
}

/* Punching and leave ------------------------------------------------------- */

function punchIn() {
  const now = new Date();
  const info = getTodayInfo(state.data, now);
  if (info.record?.leave || info.record?.checkIn) return;
  if (!info.isWorkday) {
    showToast("今天是休息日，可手动补记加班。", { tone: "warning" });
    return;
  }
  if (!isInClockInWindow(now)) {
    showToast(`不在 ${CLOCK_IN_START}–${CLOCK_IN_END} 上班打卡窗口内，可手动补记。`, {
      tone: "warning",
    });
    return;
  }

  const next = cloneData(state.data);
  next.records[info.today] = {
    date: info.today,
    leave: false,
    checkIn: formatClock(now),
    checkOut: null,
  };
  if (commit(next)) {
    showToast(`已上班打卡 · ${formatClock(now)}`, { tone: "success", iconName: "check" });
    vibrate(8);
  }
}

function punchOut() {
  const now = new Date();
  const info = getTodayInfo(state.data, now);
  if (!info.record?.checkIn || info.record.checkOut || info.record.leave) return;
  if (timeToMinutes(formatClock(now)) <= timeToMinutes(info.record.checkIn)) {
    showToast("下班时间需晚于上班时间。", { tone: "danger" });
    return;
  }

  const next = cloneData(state.data);
  next.records[info.today] = {
    ...next.records[info.today],
    checkOut: formatClock(now),
  };
  if (commit(next)) {
    const hours = netHoursFromTimes(info.record.checkIn, formatClock(now));
    showToast(`已下班打卡 · 今日净工时 ${formatHours(hours)}`, {
      tone: "success",
      iconName: "check",
    });
    vibrate(8);
  }
}

async function toggleTodayLeave() {
  const now = new Date();
  const info = getTodayInfo(state.data, now);
  if (!info.isWorkday) {
    showToast("今天休息日，不需要请假。", { tone: "warning" });
    return;
  }

  if (info.record?.leave) {
    const next = cloneData(state.data);
    delete next.records[info.today];
    if (commit(next)) {
      showToast("已取消请假。", { tone: "info", iconName: "check" });
    }
    return;
  }

  if (info.record?.checkIn || info.record?.checkOut) {
    const ok = await confirmAction({
      title: "标记今日请假？",
      message: "今天已有打卡记录，标记请假会清除今天的上下班时间。",
      confirmLabel: "标记请假",
      tone: "primary",
    });
    if (!ok) return;
  }

  const next = cloneData(state.data);
  next.records[info.today] = {
    date: info.today,
    leave: true,
    checkIn: null,
    checkOut: null,
  };
  if (commit(next)) {
    showToast("已标记请假 · 计入 8.5h。", { tone: "success", iconName: "check" });
    vibrate(8);
  }
}

/* Day editor --------------------------------------------------------------- */

function setDayError(message) {
  const el = $("day-error");
  if (el) el.textContent = message ?? "";
  if (message) {
    const card = document.querySelector("#day-dialog .modal-card");
    card?.classList.remove("shake");
    // Restart the small shake animation on repeated errors.
    void card?.offsetWidth;
    card?.classList.add("shake");
  }
}

function openDayEditor(date) {
  if (!date) return;
  if (date > todayKey()) {
    showToast("未来日期不能记录打卡。", { tone: "warning" });
    return;
  }

  const record = state.data.records[date] ?? null;
  state.editingDate = date;

  const parsed = parseDateKey(date);
  const isToday = date === todayKey();
  const isWeekend = !isWorkdayKey(date);

  $("day-eyebrow").textContent = isToday ? "EDIT TODAY" : "EDIT RECORD";
  $("day-title").textContent = `${parsed.getMonth() + 1}月${parsed.getDate()}日 · ${weekdayName(date)}`;
  $("day-leave").checked = record?.leave === true;
  $("day-in").value = record?.checkIn ?? "";
  $("day-out").value = record?.checkOut ?? "";
  $("day-delete").hidden = !record;
  $("day-error").textContent = "";
  $("leave-row").hidden = isWeekend && !record?.leave;
  $("day-warning").hidden = true;
  updateDayPreview();
  showModal($("day-dialog"));
  setDayError("");
}

function updateDayPreview() {
  const date = state.editingDate;
  if (!date) return;

  const leave = $("day-leave").checked;
  const inValue = $("day-in").value;
  const outValue = $("day-out").value;
  const isToday = date === todayKey();
  const isWeekend = !isWorkdayKey(date);

  $("day-in").disabled = leave;
  $("day-out").disabled = leave;
  $("day-error").textContent = "";

  const hint = $("day-hint");
  const warning = $("day-warning");
  warning.hidden = true;
  warning.textContent = "";

  if (hint) {
    if (leave) {
      hint.textContent = "请假日计入 8.5h，无需填写上下班时间。";
    } else if (isWeekend) {
      hint.textContent = "休息日可补记加班；加班时长计入累计，不计入目标工作日。";
    } else {
      hint.textContent = `上班打卡窗口 ${CLOCK_IN_START}–${CLOCK_IN_END}；手动补记不受窗口限制。`;
    }
  }

  if (!leave) {
    const start = timeToMinutes(inValue);
    const end = timeToMinutes(outValue);
    if (start !== null && (start < timeToMinutes(CLOCK_IN_START) || start >= timeToMinutes(CLOCK_IN_END))) {
      warning.hidden = false;
      warning.textContent = `上班时间超出 ${CLOCK_IN_START}–${CLOCK_IN_END} 打卡窗口，将作为补记保存。`;
    }
    if (start !== null && end !== null && end <= start) {
      warning.hidden = false;
      warning.textContent = "下班时间需晚于上班时间。";
    }
    if (start !== null && end === null && !isToday) {
      warning.hidden = false;
      warning.textContent = "缺少下班时间，净工时按 0 计。";
    }
  }

  let value = "—";
  let formula = "填写上下班时间后自动计算净工时。";
  if (leave) {
    value = formatHours(DAILY_TARGET_HOURS);
    formula = "无需打卡 · 按每日目标计入";
  } else {
    const start = timeToMinutes(inValue);
    const end = timeToMinutes(outValue);
    if (start !== null && end !== null && end > start) {
      value = formatHours(netHoursFromTimes(inValue, outValue));
      formula = `时间跨度 ${formatHours(spanHours(inValue, outValue))} − 休息重叠 ${formatHours(breakHoursForTimes(inValue, outValue))}`;
    } else if (start !== null && end === null && isToday) {
      value = formatHours(
        recordCredit({ date, leave: false, checkIn: inValue, checkOut: null }),
      );
      formula = "进行中 · 休息时段不计入";
    }
  }

  $("day-preview").innerHTML = `
    <span class="preview-label">净工时</span>
    <strong class="preview-value">${value}</strong>
    <span class="preview-formula">${formula}</span>
  `;
}

function saveDayForm() {
  const date = state.editingDate;
  if (!date) return;

  const leave = $("day-leave").checked;
  const inValue = $("day-in").value;
  const outValue = $("day-out").value;

  if (!leave) {
    const start = timeToMinutes(inValue);
    const end = timeToMinutes(outValue);

    if (start === null && end === null) {
      setDayError("请填写上下班时间，或点击删除。");
      return;
    }
    if (start !== null && end !== null && end <= start) {
      setDayError("下班时间需晚于上班时间。");
      return;
    }
    if (start === null && end !== null) {
      setDayError("请先填写上班时间。");
      return;
    }
  }

  const next = cloneData(state.data);
  if (leave) {
    next.records[date] = { date, leave: true, checkIn: null, checkOut: null };
  } else {
    next.records[date] = {
      date,
      leave: false,
      checkIn: $("day-in").value,
      checkOut: $("day-out").value || null,
    };
  }

  const saved = commit(next);
  if (saved) {
    const record = next.records[date];
    const toastMessage = record.leave
      ? "已保存请假 · 计入 8.5h。"
      : record.checkOut
        ? `已保存 · 净工时 ${formatHours(netHoursFromTimes(record.checkIn, record.checkOut))}`
        : "已保存 · 进行中";
    $("day-dialog").close();
    showToast(toastMessage, { tone: "success", iconName: "check" });
  }
}

async function deleteEditingDay() {
  const date = state.editingDate;
  if (!date) return;
  const ok = await confirmAction({
    title: "删除这条记录？",
    message: "删除后无法恢复，今天的打卡与请假都会被移除。",
    confirmLabel: "删除",
    tone: "danger",
  });
  if (!ok) return;

  const next = cloneData(state.data);
  delete next.records[date];
  if (commit(next)) {
    $("day-dialog").close();
    showToast("已删除该日记录。", { tone: "info", iconName: "trash" });
  } else {
    setDayError("删除失败：无法写入本地存储。");
  }
}

/* Dialogs ------------------------------------------------------------------ */

function showModal(dialog) {
  if (!dialog) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}

function closeDialog(id) {
  const dialog = $(id);
  if (dialog?.open) dialog.close();
}

function confirmAction({ title, message, confirmLabel = "确定", cancelLabel = "取消", tone = "primary" }) {
  return new Promise((resolve) => {
    const dialog = $("confirm-dialog");
    $("confirm-title").textContent = title;
    $("confirm-message").textContent = message;
    $("confirm-cancel").textContent = cancelLabel;
    const ok = $("confirm-ok");
    ok.textContent = confirmLabel;
    ok.classList.toggle("danger", tone === "danger");
    ok.classList.toggle("primary", tone !== "danger");
    state.confirmResolve = resolve;
    showModal(dialog);
  });
}

function settleConfirm(result) {
  const dialog = $("confirm-dialog");
  const resolve = state.confirmResolve;
  state.confirmResolve = null;
  if (resolve) resolve(result);
  if (dialog?.open) dialog.close();
}

/* Import / export ---------------------------------------------------------- */

function downloadFile(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportJson() {
  const bundle = {
    app: "clockin-app",
    version: 1,
    exportedAt: new Date().toISOString(),
    startedAt: state.data.startedAt,
    records: state.data.records,
  };
  downloadFile(
    `WorkLog-backup-${dateKeyFromDate(new Date())}.json`,
    JSON.stringify(bundle, null, 2),
    "application/json",
  );
  showToast("JSON 备份已导出。", { tone: "success", iconName: "download" });
}

function exportCsv() {
  downloadFile(
    WORKLOG_FILENAME,
    recordsToCsv(state.data, new Date()),
    "text/csv;charset=utf-8",
  );
  showToast("WorkLog.csv 已导出。", { tone: "success", iconName: "table" });
}

function closeImportDialog() {
  const dialog = $("import-dialog");
  if (dialog?.open) dialog.close();
  state.pendingImport = null;
  $("import-file").value = "";
}

function openImportDialog(fileName, data) {
  state.pendingImport = { fileName, data };
  const count = Object.keys(data.records).length;
  const isCsv = /\.csv$/i.test(fileName);
  $("import-title").textContent = isCsv ? "导入 WorkLog.csv" : "导入 JSON 备份";
  $("import-file-name").textContent = fileName;
  const syncOn = Boolean(loadSyncConfig());
  $("import-message").textContent =
    `检测到 ${count} 条记录。选择合并会保留现有数据并用同日期的新记录覆盖；覆盖导入会替换全部本机数据。` +
    (syncOn ? "云同步开启时，导入结果也会更新云端加密数据。" : "");
  showModal($("import-dialog"));
}

function applyImport(mode) {
  const pending = state.pendingImport;
  if (!pending) return;

  let next;
  if (mode === "replace") {
    next = cloneData(pending.data);
  } else {
    next = cloneData(state.data);
    next.records = { ...next.records, ...cloneData(pending.data.records) };
    next.startedAt = [next.startedAt, pending.data.startedAt].sort()[0];
  }

  try {
    saveData(next);
  } catch {
    closeImportDialog();
    showToast("导入失败：无法写入本地存储。", { tone: "danger" });
    return;
  }

  state.data = next;
  const count = Object.keys(pending.data.records).length;
  closeImportDialog();
  renderAll({ celebrate: false });
  markLocalDataDirty();
  showToast(
    mode === "replace" ? `已覆盖导入 ${count} 条记录。` : `已合并导入 ${count} 条记录。`,
    { tone: "success", iconName: "check" },
  );
}

async function resetAllData() {
  const syncOn = Boolean(loadSyncConfig());
  const ok = await confirmAction({
    title: syncOn ? "清空本机与云端数据？" : "清空本机数据？",
    message: syncOn
      ? "所有打卡记录、请假和统计都会清空，并同步清空云端加密数据，且无法恢复。建议先导出 JSON 备份。"
      : "所有打卡记录、请假和统计都会清空，且无法恢复。建议先导出 WorkLog.csv 或 JSON 备份。",
    confirmLabel: "清空",
    tone: "danger",
  });
  if (!ok) return;

  const next = { version: 1, startedAt: todayKey(), records: {} };
  try {
    saveData(next);
  } catch {
    showToast("清空失败：无法写入本地存储。", { tone: "danger" });
    return;
  }
  state.data = next;
  state.viewYear = state.now.getFullYear();
  state.viewMonth = state.now.getMonth();
  renderAll({ celebrate: false });
  markLocalDataDirty();
  showToast(
    loadSyncConfig() ? "已清空本机数据，云端将在同步后清空。" : "已清空本机数据。",
    { tone: "info", iconName: "trash" },
  );
}

function handleFileImport(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onerror = () => showToast("读取文件失败。", { tone: "danger" });
  reader.onload = () => {
    try {
      const text = String(reader.result).replace(/^\uFEFF/, "");
      const trimmed = text.trim();
      const looksLikeJson =
        /\.json$/i.test(file.name) || trimmed.startsWith("{") || trimmed.startsWith("[");
      const data = looksLikeJson
        ? normalizeImport(JSON.parse(text))
        : parseWorkLogCsv(text);
      openImportDialog(file.name, data);
    } catch (error) {
      const message = error instanceof Error ? error.message : "文件格式不正确。";
      showToast(`导入失败：${message}`, { tone: "danger" });
      $("import-file").value = "";
    }
  };
  reader.readAsText(file, "utf-8");
}

function normalizeImport(raw) {
  return normalizeData(raw, new Date());
}

/* Month navigation --------------------------------------------------------- */

function shiftMonth(delta) {
  let year = state.viewYear;
  let month = state.viewMonth + delta;
  if (month < 0) {
    month = 11;
    year -= 1;
  } else if (month > 11) {
    month = 0;
    year += 1;
  }
  const now = new Date();
  if (year * 12 + month > now.getFullYear() * 12 + now.getMonth()) return;
  state.viewYear = year;
  state.viewMonth = month;
  renderMonthView(true);
}

function goToCurrentMonth() {
  const now = new Date();
  state.viewYear = now.getFullYear();
  state.viewMonth = now.getMonth();
  renderMonthView(true);
}

/* Theme -------------------------------------------------------------------- */

function updateThemeMeta(theme) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#111317" : "#f6f5f0");
  const button = $("theme-toggle");
  if (button) {
    button.setAttribute("aria-label", theme === "dark" ? "切换到浅色主题" : "切换到深色主题");
    button.title = theme === "dark" ? "切换到浅色主题" : "切换到深色主题";
  }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  updateThemeMeta(theme);
}

function toggleTheme(originEvent) {
  const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  const next = current === "dark" ? "light" : "dark";
  const button = $("theme-toggle");
  const rect = button?.getBoundingClientRect();
  const x = originEvent?.clientX || (rect ? rect.left + rect.width / 2 : window.innerWidth / 2);
  const y = originEvent?.clientY || (rect ? rect.top + rect.height / 2 : window.innerHeight / 2);

  const apply = () => {
    applyTheme(next);
    saveTheme(next);
  };

  if (document.startViewTransition && !REDUCED_MOTION) {
    document.documentElement.style.setProperty("--vt-x", `${x}px`);
    document.documentElement.style.setProperty("--vt-y", `${y}px`);
    document.startViewTransition(apply);
  } else {
    apply();
  }
}

/* Toasts ------------------------------------------------------------------- */

function showToast(message, { tone = "info", iconName = "info", duration = 3200 } = {}) {
  const stack = $("toasts");
  if (!stack) return;

  while (stack.children.length >= 4) stack.firstElementChild?.remove();

  const toast = document.createElement("div");
  toast.className = "toast";
  toast.dataset.tone = tone;
  toast.innerHTML = `<span class="toast-icon" aria-hidden="true">${icon(iconName)}</span><span class="toast-text"></span>`;
  toast.querySelector(".toast-text").textContent = message;
  stack.append(toast);

  window.setTimeout(() => {
    toast.classList.add("is-leaving");
    const remove = () => toast.remove();
    toast.addEventListener("animationend", remove, { once: true });
    window.setTimeout(remove, 600);
  }, duration);
}

/* Celebration -------------------------------------------------------------- */

let confettiFrame = 0;
let confettiParticles = [];

function getCssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function resizeConfetti() {
  const canvas = $("confetti");
  if (!canvas) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
  canvas.style.width = `${window.innerWidth}px`;
  canvas.style.height = `${window.innerHeight}px`;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function burstConfetti() {
  if (REDUCED_MOTION) return;
  const canvas = $("confetti");
  if (!canvas) return;

  const ctx = resizeConfetti();
  if (!ctx) return;

  window.cancelAnimationFrame(confettiFrame);
  const colors = [
    getCssVar("--orange"),
    getCssVar("--gold"),
    getCssVar("--teal"),
    getCssVar("--cobalt"),
    "#f7f6f2",
  ].filter(Boolean);

  const ring = $("card-month")?.querySelector(".ring")?.getBoundingClientRect();
  const ox = ring ? ring.left + ring.width / 2 : window.innerWidth / 2;
  const oy = ring ? ring.top + ring.height / 2 : window.innerHeight * 0.35;

  confettiParticles = Array.from({ length: 140 }, () => {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.35;
    const speed = 6 + Math.random() * 15;
    return {
      x: ox + (Math.random() - 0.5) * 60,
      y: oy + (Math.random() - 0.5) * 30,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: 4 + Math.random() * 6,
      color: colors[Math.floor(Math.random() * colors.length)],
      rotation: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.24,
      life: 0,
      ttl: 1.6 + Math.random() * 0.9,
      shape: Math.random() > 0.45 ? "rect" : "dot",
    };
  });

  let last = performance.now();
  const started = last;

  const frame = (time) => {
    const dt = Math.min(24, time - last) / 1000;
    last = time;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    let alive = 0;
    for (const p of confettiParticles) {
      p.life += dt;
      if (p.life > p.ttl) continue;
      alive += 1;
      p.vy += 26 * dt;
      p.vx *= 0.992;
      p.x += p.vx * dt * 60;
      p.y += p.vy * dt * 60;
      p.rotation += p.spin;
      const fade = Math.max(0, 1 - p.life / p.ttl);
      ctx.save();
      ctx.globalAlpha = fade;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      ctx.fillStyle = p.color;
      if (p.shape === "rect") {
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, p.size / 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    if (alive > 0 && time - started < 3200) {
      confettiFrame = window.requestAnimationFrame(frame);
    } else {
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      confettiParticles = [];
    }
  };

  confettiFrame = window.requestAnimationFrame(frame);
}

function celebrateTarget() {
  showToast("本月已达标 · 今天可以收工了", {
    tone: "success",
    iconName: "sparkles",
    duration: 4200,
  });
  burstConfetti();
  vibrate([10, 30, 10]);
}

/* Service worker / install ------------------------------------------------ */

function updateNetworkUi() {
  const pill = $("net-pill");
  if (!pill) return;
  const text = $("net-text");
  const offline = !navigator.onLine;
  const visible = offline || state.swReady;
  pill.hidden = !visible;
  pill.classList.toggle("is-offline", offline);
  if (text) text.textContent = offline ? "离线模式" : "离线可用";
}

function setupServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (!/^https?:$/.test(location.protocol)) return;
  navigator.serviceWorker
    .register("./sw.js")
    .then(() => navigator.serviceWorker.ready)
    .then(() => {
      state.swReady = true;
      updateNetworkUi();
    })
    .catch(() => {
      // The app still works online; the offline badge stays hidden.
    });
}

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true
  );
}

function setupInstallPrompt() {
  const button = $("install-btn");
  if (!button) return;
  if (isStandalone()) button.hidden = true;

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    state.installPrompt = event;
    if (!isStandalone()) button.hidden = false;
  });

  window.addEventListener("appinstalled", () => {
    state.installPrompt = null;
    button.hidden = true;
    showToast("已安装到主屏幕。", { tone: "success", iconName: "check" });
  });
}

async function promptInstall() {
  const prompt = state.installPrompt;
  if (!prompt) return;
  prompt.prompt();
  try {
    await prompt.userChoice;
  } finally {
    state.installPrompt = null;
    $("install-btn").hidden = true;
  }
}

/* Ambient interactions ----------------------------------------------------- */

function setupCardSpotlights() {
  document.querySelectorAll(".card").forEach((card) => {
    card.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "mouse") return;
      const rect = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${event.clientX - rect.left}px`);
      card.style.setProperty("--my", `${event.clientY - rect.top}px`);
    });
    card.addEventListener("pointerleave", () => {
      card.style.removeProperty("--mx");
      card.style.removeProperty("--my");
    });
  });
}

function setupCursorGlow() {
  if (!window.matchMedia("(pointer: fine)").matches) return;
  const glow = $("cursor-glow");
  if (!glow) return;

  let frame = 0;
  const move = (event) => {
    state.lastCursorEvent = { x: event.clientX, y: event.clientY };
    if (frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (!state.lastCursorEvent) return;
      document.documentElement.style.setProperty("--cursor-x", `${state.lastCursorEvent.x}px`);
      document.documentElement.style.setProperty("--cursor-y", `${state.lastCursorEvent.y}px`);
    });
  };

  window.addEventListener("pointermove", move, { passive: true });
  window.addEventListener("pointerleave", () => {
    glow.classList.add("is-hidden");
  });
  window.addEventListener("pointerenter", () => {
    glow.classList.remove("is-hidden");
  });
}

function setupRipples() {
  if (REDUCED_MOTION) return;
  document.addEventListener("pointerdown", (event) => {
    const origin = event.target instanceof Element ? event.target : null;
    const target = origin?.closest(".btn, .icon-btn, .cal-cell, .record-row, .chip-btn");
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 1.8;
    const ripple = document.createElement("span");
    ripple.className = "ripple";
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${event.clientX - rect.left}px`;
    ripple.style.top = `${event.clientY - rect.top}px`;
    target.append(ripple);
    ripple.addEventListener("animationend", () => ripple.remove(), { once: true });
  });
}

/* Global actions ----------------------------------------------------------- */

async function handleAction(action, target, event) {
  switch (action) {
    case "theme":
      toggleTheme(event);
      break;
    case "install":
      await promptInstall();
      break;
    case "punch-in":
      punchIn();
      break;
    case "punch-out":
      punchOut();
      break;
    case "toggle-leave":
      await toggleTodayLeave();
      break;
    case "edit-day":
    case "open-day":
      openDayEditor(target.dataset.date);
      break;
    case "month-prev":
      shiftMonth(-1);
      break;
    case "month-next":
      shiftMonth(1);
      break;
    case "go-today":
      goToCurrentMonth();
      break;
    case "export-json":
      exportJson();
      break;
    case "export-csv":
      exportCsv();
      break;
    case "import":
      $("import-file").click();
      break;
    case "reset":
      await resetAllData();
      break;
    case "sync-settings":
      openSyncSettings();
      break;
    case "sync-resolve":
      if (state.syncPending) presentSyncConflict();
      else openSyncSettings();
      break;
    case "close-dialog": {
      const dialog = target.closest("dialog");
      if (dialog?.id === "confirm-dialog") settleConfirm(false);
      else if (dialog?.id === "import-dialog") closeImportDialog();
      else if (dialog?.open) dialog.close();
      break;
    }
    default:
      break;
  }
}

/* Initialisation ---------------------------------------------------------- */

function init() {
  updateThemeMeta(document.documentElement.dataset.theme === "dark" ? "dark" : "light");

  document.addEventListener("click", (event) => {
    const origin = event.target instanceof Element ? event.target : null;
    const target = origin?.closest("[data-action]");
    if (!target) return;
    handleAction(target.dataset.action, target, event);
  });

  $("day-form").addEventListener("submit", (event) => {
    event.preventDefault();
    saveDayForm();
  });

  $("day-leave").addEventListener("change", updateDayPreview);
  $("day-in").addEventListener("input", updateDayPreview);
  $("day-out").addEventListener("input", updateDayPreview);
  $("day-delete").addEventListener("click", deleteEditingDay);

  $("confirm-ok").addEventListener("click", () => settleConfirm(true));
  $("confirm-cancel").addEventListener("click", () => settleConfirm(false));
  $("import-merge").addEventListener("click", () => applyImport("merge"));
  $("import-replace").addEventListener("click", () => applyImport("replace"));
  $("import-cancel").addEventListener("click", closeImportDialog);
  $("import-file").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    handleFileImport(file);
  });

  $("sync-form").addEventListener("submit", (event) => {
    event.preventDefault();
    saveSyncForm();
  });
  $("sync-disconnect").addEventListener("click", disconnectSync);
  $("sync-conflict-later").addEventListener("click", dismissSyncConflict);
  $("sync-conflict-remote").addEventListener("click", resolveSyncWithRemote);
  $("sync-conflict-local").addEventListener("click", resolveSyncWithLocal);

  document.querySelectorAll("dialog.modal").forEach((dialog) => {
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      if (dialog.id === "confirm-dialog") settleConfirm(false);
      else if (dialog.id === "import-dialog") closeImportDialog();
      else dialog.close();
    });
    dialog.addEventListener("close", () => {
      if (dialog.id === "day-dialog") state.editingDate = null;
      if (dialog.id === "confirm-dialog" && state.confirmResolve) {
        const resolve = state.confirmResolve;
        state.confirmResolve = null;
        resolve(false);
      }
      if (dialog.id === "sync-dialog") {
        $("sync-key").value = "";
        $("sync-passphrase").value = "";
        $("sync-passphrase-confirm").value = "";
        setSyncFormError("");
      }
    });
  });

  window.addEventListener("online", () => {
    updateNetworkUi();
    if (state.syncConfig) scheduleSync(100);
  });
  window.addEventListener("offline", () => {
    updateNetworkUi();
    if (state.syncConfig && !state.syncPending) {
      state.syncStatus = "offline";
      updateSyncUi();
    }
  });
  window.addEventListener("resize", () => {
    if (confettiParticles.length) resizeConfetti();
  });

  window.addEventListener("storage", (event) => {
    if (event.key === DATA_KEY && event.newValue) {
      try {
        state.data = normalizeImport(JSON.parse(event.newValue));
        renderAll({ celebrate: false });
      } catch {
        // Ignore a malformed value from another tab.
      }
    } else if (event.key === THEME_KEY) {
      if (event.newValue === "light" || event.newValue === "dark") {
        applyTheme(event.newValue);
      }
    } else if (event.key === SYNC_CONFIG_KEY) {
      state.syncConfig = loadSyncConfig();
      state.syncGeneration += 1;
      if (state.syncConfig) {
        state.syncStatus = state.syncPending ? "conflict" : "idle";
        state.syncError = "";
        updateSyncUi();
        scheduleSync(100);
      } else {
        state.syncStatus = "unconfigured";
        state.syncPending = null;
        state.syncError = "";
        updateSyncUi();
      }
    }
  });

  setupCardSpotlights();
  setupCursorGlow();
  setupRipples();
  setupInstallPrompt();
  setupServiceWorker();
  updateNetworkUi();

  renderAll({ celebrate: false, animateCalendar: true });
  document.documentElement.dataset.ready = "1";

  initCloudSync();
  window.setInterval(() => refreshLive({ celebrate: true }), 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      refreshLive({ celebrate: true });
      if (state.syncConfig) scheduleSync(160);
    }
  });
}

init();
