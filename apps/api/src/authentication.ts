import { createClerkClient } from "@clerk/express";

const authorizedParties = ["http://127.0.0.1:3000", "http://localhost:3000"];
const bearer = /^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i;

export type VerifySession = (
  authorization: string | undefined,
) => Promise<{ issuer: string; subject: string } | null>;

export function createSessionVerifier(
  publishableKey: string,
  secretKey: string,
  issuer: string,
  jwtKey?: string,
): VerifySession {
  const clerk = createClerkClient({ publishableKey, secretKey, telemetry: { disabled: true } });

  return async (authorization) => {
    if (!authorization || !bearer.test(authorization)) return null;
    try {
      // Forward only the bearer token to Clerk's request verifier. Express accepts
      // neither browser cookies nor client-supplied identity or proxy headers.
      const state = await clerk.authenticateRequest(
        new Request("http://127.0.0.1", { headers: { Authorization: authorization } }),
        { acceptsToken: "session_token", authorizedParties, issuer, jwtKey, clockSkewInMs: 0 },
      );
      if (!state.isAuthenticated) return null;
      const { userId, sessionId, sessionClaims } = state.toAuth();
      if (
        !userId ||
        !sessionId ||
        sessionClaims.iss !== issuer ||
        !sessionClaims.azp ||
        !authorizedParties.includes(sessionClaims.azp)
      )
        return null;
      return { issuer, subject: userId };
    } catch {
      return null;
    }
  };
}
