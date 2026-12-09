"use client";

import { Icon } from "./dashboard/icons";

function toggleTheme() {
  const root = document.documentElement;
  const dark = root.dataset.theme
    ? root.dataset.theme === "dark"
    : window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = dark ? "light" : "dark";
  root.dataset.theme = theme;
  try {
    localStorage.setItem("impactlens-theme", theme);
  } catch {
    // The current tab still supports theming when persistent storage is unavailable.
  }
}

export function ThemeToggle() {
  return (
    <button
      type="button"
      className="icon-button theme-toggle"
      aria-label="Toggle color theme"
      title="Toggle color theme"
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
