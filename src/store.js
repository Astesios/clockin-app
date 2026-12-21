// localStorage persistence for clockin-app.
// The app still works in memory if storage is unavailable; callers catch write errors.

import { createData, normalizeData } from "./core.js";

export const DATA_KEY = "clockin.data.v1";
export const THEME_KEY = "clockin.theme";

export function loadData(now = new Date()) {
  let raw = null;
  try {
    raw = localStorage.getItem(DATA_KEY);
  } catch {
    return createData(now);
  }

  if (!raw) {
    const data = createData(now);
    try {
      localStorage.setItem(DATA_KEY, JSON.stringify(data));
    } catch {
      // Private mode or full storage: keep the in-memory data.
    }
    return data;
  }

  try {
    return normalizeData(JSON.parse(raw), now);
  } catch {
    // Keep a copy of anything unreadable instead of silently overwriting it.
    try {
      localStorage.setItem(`${DATA_KEY}.broken`, raw);
    } catch {
      // ignore
    }
    const data = createData(now);
    try {
      localStorage.setItem(DATA_KEY, JSON.stringify(data));
    } catch {
      // ignore
    }
    return data;
  }
}

export function saveData(data) {
  localStorage.setItem(DATA_KEY, JSON.stringify(data));
}

export function resetStoredData(now = new Date()) {
  const data = createData(now);
  saveData(data);
  return data;
}

export function loadTheme(themeKey = THEME_KEY) {
  try {
    const value = localStorage.getItem(themeKey);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

export function saveTheme(theme, themeKey = THEME_KEY) {
  try {
    localStorage.setItem(themeKey, theme);
  } catch {
    // The theme still applies for this session.
  }
}
