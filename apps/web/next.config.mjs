import { Buffer } from "node:buffer";
import process from "node:process";

export default function config(phase) {
  if (phase === "phase-production-server" || phase === "phase-development-server") {
    const publicKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "";
    const secretKey = process.env.CLERK_SECRET_KEY ?? "";
    if (
      !/^pk_(test|live)_[A-Za-z0-9+/]+={0,2}$/.test(publicKey) ||
      !/^[a-z0-9]+(?:[.-][a-z0-9]+)+\$$/i.test(
        Buffer.from(publicKey.slice(8), "base64").toString("utf8"),
      )
    ) {
      throw new Error("Set a valid NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY in apps/web/.env.local.");
    }
    if (!/^sk_(test|live)_[A-Za-z0-9_-]+$/.test(secretKey)) {
      throw new Error("Set a valid CLERK_SECRET_KEY in apps/web/.env.local.");
    }
    if (publicKey.slice(3, 7) !== secretKey.slice(3, 7)) {
      throw new Error("Use Clerk keys from the same instance type.");
    }
  }

  return {
    agentRules: false,
    poweredByHeader: false,
    // Keep Clerk's internal continuation on the loopback host used by Next's router.
    skipProxyUrlNormalize: true,
    async headers() {
      return [
        {
          source: "/:path*",
          headers: [
            { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
            { key: "Referrer-Policy", value: "no-referrer" },
            { key: "X-Content-Type-Options", value: "nosniff" },
            { key: "X-Frame-Options", value: "DENY" },
          ],
        },
      ];
    },
  };
}
