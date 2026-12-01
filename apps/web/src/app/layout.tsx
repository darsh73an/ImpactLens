import type { Metadata } from "next";
import type { ReactNode } from "react";

import "@xyflow/react/dist/style.css";
import "./globals.css";
import "./report.css";

export const metadata: Metadata = {
  title: "ImpactLens — Code Change Analysis",
  description:
    "Compare two revisions of a public GitHub repository and inspect the resulting analysis run.",
};

const restoreTheme = `try {
  const theme = localStorage.getItem("impactlens-theme");
  if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
} catch {}`;

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: restoreTheme }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
