import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

const authorizedParties = ["http://127.0.0.1:3000", "http://localhost:3000"];

export default clerkMiddleware(
  (_auth, request) => {
    const response = NextResponse.next();
    response.headers.set("Cache-Control", "private, no-store");
    if (request.nextUrl.pathname.startsWith("/api/")) {
      response.headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    } else {
      const key = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
      if (!key) throw new Error("Missing NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.");
      const frontend = `https://${Buffer.from(key.slice(8), "base64").toString("utf8").slice(0, -1)}`;
      const challenge = "https://challenges.cloudflare.com https://*.protect.clerk.com";
      const devScripts = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
      response.headers.set(
        "Content-Security-Policy",
        [
          "default-src 'self'",
          `script-src 'self' 'unsafe-inline'${devScripts} ${frontend} ${challenge}`,
          "script-src-attr 'none'",
          `connect-src 'self' ${frontend} https://*.protect.clerk.com:*`,
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: https://img.clerk.com",
          "worker-src 'self' blob:",
          `frame-src 'self' ${challenge}`,
          "object-src 'none'",
          "base-uri 'none'",
          "frame-ancestors 'none'",
          "form-action 'self'",
        ].join("; "),
      );
    }
    return response;
  },
  { authorizedParties, signInUrl: "/sign-in", signUpUrl: "/sign-up" },
);

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
