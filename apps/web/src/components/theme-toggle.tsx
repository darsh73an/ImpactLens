"use client";

import { useSyncExternalStore } from "react";

import { Icon } from "./dashboard/icons";

const themeKey = "impactlens-theme";
const changeEvent = "impactlens:theme";
const systemDark = "(prefers-color-scheme: dark)";

function isDark() {
  const theme = document.documentElement.dataset.theme;
  return theme ? theme === "dark" : window.matchMedia(systemDark).matches;
}

function subscribe(listener: () => void) {
  const media = window.matchMedia(systemDark);
  function sync(event: StorageEvent) {
    if (event.key !== themeKey && event.key !== null) return;
    if (event.newValue === "light" || event.newValue === "dark") {
      document.documentElement.dataset.theme = event.newValue;
    } else {
      delete document.documentElement.dataset.theme;
    }
    listener();
  }
  media.addEventListener("change", listener);
  window.addEventListener("storage", sync);
  window.addEventListener(changeEvent, listener);
  return () => {
    media.removeEventListener("change", listener);
    window.removeEventListener("storage", sync);
    window.removeEventListener(changeEvent, listener);
  };
}

function toggleTheme() {
  const theme = isDark() ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  window.dispatchEvent(new Event(changeEvent));
  try {
    localStorage.setItem(themeKey, theme);
  } catch {
    // Storage may be unavailable in private browsing.
  }
}

export function ThemeToggle() {
  const dark = useSyncExternalStore(subscribe, isDark, () => false);
  return (
    <button
      type="button"
      className="icon-button theme-toggle"
      aria-label="Toggle color theme"
      aria-pressed={dark}
      title={dark ? "Switch to light theme" : "Switch to dark theme"}
      onClick={toggleTheme}
    >
      <span className="theme-moon">
        <Icon name="moon" />
      </span>
      <span className="theme-sun">
        <Icon name="sun" />
      </span>
    </button>
  );
}
