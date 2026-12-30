import type { ReactNode } from "react";

const icons = {
  lens: (
    <>
      <circle cx="12" cy="12" r="6.5" />
      <circle cx="12" cy="12" r="2.25" />
      <path d="M12 2.5v3m0 13v3M2.5 12h3m13 0h3" />
    </>
  ),
  compare: (
    <>
      <circle cx="6" cy="6" r="2" />
      <circle cx="6" cy="18" r="2" />
      <circle cx="18" cy="7" r="2" />
      <path d="M6 8v8m0-2h6a6 6 0 0 0 6-5" />
    </>
  ),
  history: (
    <>
      <path d="M3 12a9 9 0 1 1 2.6 6.4M3 6v6h6m3-5v5l3 2" />
    </>
  ),
  github: (
    <path d="M9 19c-4 .9-4-2-6-2m12 4v-3.4c0-1 .1-1.4-.5-2 2.4-.3 4.9-1.2 4.9-5.3a4.1 4.1 0 0 0-1.1-2.9 3.9 3.9 0 0 0-.1-2.9s-.9-.3-3 1.1a10.8 10.8 0 0 0-5.4 0c-2.1-1.4-3-1.1-3-1.1a3.9 3.9 0 0 0-.1 2.9 4.1 4.1 0 0 0-1.1 2.9c0 4.1 2.5 5 4.9 5.3-.5.5-.5 1-.5 2V21" />
  ),
  branch: (
    <>
      <circle cx="6" cy="6" r="2" />
      <circle cx="6" cy="18" r="2" />
      <circle cx="18" cy="6" r="2" />
      <path d="M6 8v8m12-8c0 6-12 2-12 8" />
    </>
  ),
  run: <path d="m9 5 11 7-11 7z" />,
  shield: (
    <>
      <path d="m12 3 7 3v5c0 4.9-3 7.8-7 10-4-2.2-7-5.1-7-10V6z" />
      <path d="m9.5 12 1.8 1.8 3.4-3.6" />
    </>
  ),
  files: (
    <>
      <path d="M9 3h7l4 4v11H9zM5 7H4v14h12v-1m0-17v5h4" />
    </>
  ),
  code: <path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16" />,
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 1 1 8 0v4m-4 4v2" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m7 9 3 3-3 3m6 0h4" />
    </>
  ),
  check: <path d="m5 12 4 4L19 6" />,
  warning: (
    <>
      <path d="M10.3 4.9 3 18a1 1 0 0 0 .9 1.5h16.2A1 1 0 0 0 21 18L13.7 4.9a2 2 0 0 0-3.4 0ZM12 9v4m0 3v.1" />
    </>
  ),
  chevron: <path d="m9 6 6 6-6 6" />,
  arrow: <path d="M4 12h15m-6-6 6 6-6 6" />,
  refresh: <path d="M20 10a8 8 0 0 0-13.7-4L4 8m0-5v5h5m-5 6a8 8 0 0 0 13.7 4l2.3-2m0 5v-5h-5" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19m0-14-1.4 1.4M6.4 17.6 5 19" />
    </>
  ),
  moon: <path d="M21 13.1A9 9 0 0 1 10.9 3 9 9 0 1 0 21 13.1Z" />,
  monitor: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M9 21h6m-3-4v4" />
    </>
  ),
  overview: <path d="M3 4h7v7H3zm11 0h7v7h-7zM3 15h7v5H3zm11 0h7v5h-7z" />,
  graph: (
    <>
      <rect x="3" y="9" width="6" height="6" rx="1" />
      <rect x="15" y="3" width="6" height="6" rx="1" />
      <rect x="15" y="15" width="6" height="6" rx="1" />
      <path d="M9 12h3m0 0V6h3m-3 6v6h3" />
    </>
  ),
  endpoints: <path d="M5 6h14M5 12h14M5 18h14M8 3v6m8 0v6m-6 0v6" />,
  tests: <path d="M9 3h6m-5 0v7l-5 8a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-8V3M8 15h8" />,
  external: <path d="M13 5h6v6m0-6-9 9m8 0v5H5V6h5" />,
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="5.8" />
      <path d="m15 15 4 4" />
    </>
  ),
  spinner: <path d="M20 12a8 8 0 1 1-8-8" />,
} satisfies Record<string, ReactNode>;

export function Icon({ name, spinning = false }: { name: keyof typeof icons; spinning?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={spinning ? "icon spin" : "icon"}
    >
      {icons[name]}
    </svg>
  );
}
