import { ClerkProvider } from "@clerk/nextjs";
import { connection } from "next/server";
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

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  await connection();
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: restoreTheme }} />
      </head>
      <body>
        <ClerkProvider
          dynamic
          signInUrl="/sign-in"
          signUpUrl="/sign-up"
          signInFallbackRedirectUrl="/"
          signUpFallbackRedirectUrl="/"
          afterSignOutUrl="/sign-in"
          telemetry={false}
          appearance={{
            variables: {
              colorPrimary: "var(--primary)",
              colorPrimaryForeground: "var(--primary-foreground)",
              colorBackground: "var(--card)",
              colorForeground: "var(--foreground)",
              colorMutedForeground: "var(--muted-foreground)",
              colorInput: "var(--field)",
              colorInputForeground: "var(--foreground)",
              colorBorder: "var(--border)",
              colorMuted: "var(--muted)",
              colorRing: "var(--ring)",
              colorSuccess: "var(--success)",
              colorWarning: "var(--warning)",
              colorDanger: "var(--destructive)",
              borderRadius: "var(--radius)",
              fontFamily: "inherit",
            },
            elements: {
              cardBox: {
                boxShadow: "var(--panel-shadow)",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius)",
                background: "var(--card)",
              },
              card: { background: "var(--card)", boxShadow: "none" },
              headerTitle: {
                color: "var(--foreground)",
                letterSpacing: "-0.035em",
                fontWeight: 700,
              },
              headerSubtitle: { color: "var(--muted-foreground)" },
              footer: { background: "var(--sidebar)", borderTop: "1px solid var(--border)" },
              footerActionLink: { color: "var(--accent-foreground)" },
              userButtonTrigger: {
                border: "1px solid var(--input)",
                borderRadius: "50%",
                padding: "2px",
              },
              userButtonPopoverActionButton: { color: "var(--foreground)" },
              userButtonPopoverFooter: { background: "var(--sidebar)" },
              userButtonPopoverCard: {
                boxShadow: "var(--overlay-shadow)",
                maxWidth: "calc(100vw - 1.5rem)",
                background: "var(--card)",
                color: "var(--foreground)",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius)",
              },
              formFieldInput: {
                borderColor: "var(--input)",
                borderRadius: "var(--control-radius)",
                minHeight: "var(--control-height)",
              },
              formButtonPrimary: {
                minHeight: "var(--control-height)",
                borderRadius: "var(--control-radius)",
              },
              socialButtonsBlockButton: {
                background: "var(--sidebar)",
                color: "var(--foreground)",
                border: "1px solid var(--input)",
                borderRadius: "var(--control-radius)",
                minHeight: "var(--control-height)",
                boxShadow: "none",
              },
            },
          }}
        >
          {children}
        </ClerkProvider>
      </body>
    </html>
  );
}
