"use client";

import { ClerkFailed, ClerkLoaded, ClerkLoading, SignIn, SignUp } from "@clerk/nextjs";

import { Brand, ImpactDiagram } from "./brand";
import { Icon } from "./dashboard/icons";
import { ThemeToggle } from "./theme-toggle";

export function AuthScreen({ mode }: { mode: "sign-in" | "sign-up" }) {
  return (
    <main className="auth-screen" aria-labelledby="auth-title">
      <header className="auth-bar">
        <Brand />
        <ThemeToggle />
      </header>
      <div className="auth-layout">
        <section className="auth-intro panel">
          <div className="hero-copy">
            <span className="platform-label">
              <Icon name="github" /> Public GitHub repositories
            </span>
            <h1 id="auth-title">See the impact of a code change</h1>
            <p>
              Compare two Git revisions to trace downstream dependencies, review risk, and find
              relevant tests.
            </p>
          </div>
          <ImpactDiagram />
        </section>
        <div className="auth-content">
          <ClerkLoading>
            <p role="status">
              <Icon name="spinner" spinning />
              {mode === "sign-in" ? "Loading sign-in…" : "Loading sign-up…"}
            </p>
          </ClerkLoading>
          <ClerkFailed>
            <p role="alert">
              <Icon name="warning" />
              {mode === "sign-in" ? "Sign-in" : "Sign-up"} could not load. Refresh this page to try
              again.
            </p>
          </ClerkFailed>
          <ClerkLoaded>
            {mode === "sign-in" ? (
              <SignIn path="/sign-in" signUpUrl="/sign-up" />
            ) : (
              <SignUp path="/sign-up" signInUrl="/sign-in" />
            )}
          </ClerkLoaded>
        </div>
      </div>
    </main>
  );
}
