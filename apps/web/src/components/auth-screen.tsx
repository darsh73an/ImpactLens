"use client";

import { ClerkFailed, ClerkLoaded, ClerkLoading, SignIn, SignUp } from "@clerk/nextjs";

import { Icon } from "./dashboard/icons";

export function AuthScreen({ mode }: { mode: "sign-in" | "sign-up" }) {
  return (
    <main className="auth-screen" aria-labelledby="auth-title">
      <div className="auth-intro">
        <h1 className="wordmark" id="auth-title">
          <span className="brand-mark">
            <Icon name="lens" />
          </span>
          <span>ImpactLens</span>
        </h1>
        <p>Compare public GitHub revisions and see where code changes have an impact.</p>
      </div>
      <ClerkLoading>
        <p role="status">Loading secure sign-in…</p>
      </ClerkLoading>
      <ClerkFailed>
        <p role="alert">Sign-in could not load. Refresh this page to try again.</p>
      </ClerkFailed>
      <ClerkLoaded>
        {mode === "sign-in" ? (
          <SignIn path="/sign-in" signUpUrl="/sign-up" />
        ) : (
          <SignUp path="/sign-up" signInUrl="/sign-in" />
        )}
      </ClerkLoaded>
    </main>
  );
}
