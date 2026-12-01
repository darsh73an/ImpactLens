import process from "node:process";

export default {
  agentRules: false,
  poweredByHeader: false,
  async headers() {
    const scripts = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
    const policy = [
      "default-src 'self'",
      // The prerendered Next.js page and early theme restoration use inline scripts.
      `script-src 'self' 'unsafe-inline'${scripts}`,
      "script-src-attr 'none'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
    ].join("; ");
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: policy },
          { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};
