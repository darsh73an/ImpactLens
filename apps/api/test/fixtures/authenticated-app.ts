import { createApp } from "../../src/app.js";

export const fixtureIssuer = "https://impactlens-fixture.example";

export function createAuthenticatedApp(
  store?: Parameters<typeof createApp>[0],
  queue?: Parameters<typeof createApp>[1],
  subject = "user_api_fixture",
) {
  return createApp(store, queue, () => Promise.resolve({ issuer: fixtureIssuer, subject }));
}

export const app = createAuthenticatedApp();
