"use client";

import { ClerkFailed, ClerkLoaded, ClerkLoading, SignIn, SignUp } from "@clerk/nextjs";

import { Icon } from "./dashboard/icons";
import { ThemeToggle } from "./theme-toggle";

export function AuthScreen({ mode }: { mode: "sign-in" | "sign-up" }) {
  return (
    <main className="auth-screen" aria-labelledby="auth-title">
      <header className="auth-bar">
        <h1 className="wordmark" id="auth-title">
          <span className="brand-mark">
            <Icon name="lens" />
          </span>
          <span>ImpactLens</span>
        </h1>
        <ThemeToggle />
      </header>
      <div className="auth-content">
        <ClerkLoading>
          <p role="status">
            <Icon name="spinner" spinning />
            Loading secure sign-in…
          </p>
        </ClerkLoading>
        <ClerkFailed>
          <p role="alert">
            <Icon name="warning" />
            Sign-in could not load. Refresh this page to try again.
          </p>
        </ClerkFailed>
        <ClerkLoaded>
          {mode === "sign-in" ? (
            <SignIn path="/sign-in" signUpUrl="/sign-up" />
          ) : (
            <SignUp path="/sign-up" signInUrl="/sign-in" />
          )}
        </ClerkLoaded>
        <p className="auth-description">
          Compare public GitHub revisions and see where code changes have an impact.
        </p>
      </div>
    </main>
  );
}
