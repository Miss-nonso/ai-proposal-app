import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // react-pdf uses Node APIs and native font parsing; keep it out of the bundle.
  serverExternalPackages: ["@react-pdf/renderer"],
  // Embedded PDF fonts are read from disk at runtime; make sure Vercel ships them.
  outputFileTracingIncludes: {
    "/**": ["./src/pdf/fonts/**/*"],
  },
  poweredByHeader: false,
  // Alert emails sent before 5465a22 (2026-12-31) linked to /login/proposals/… and /login/alerts because
  // APP_BASE_URL ended in /login. Those emails stay in inboxes, so send their links to the right pages.
  // Only these two paths: /login, /login/forgot and /login/reset/… are real pages and are untouched.
  redirects() {
    return [
      { source: "/login/proposals/:path*", destination: "/proposals/:path*", permanent: false },
      { source: "/login/alerts", destination: "/alerts", permanent: false },
    ];
  },
  // Development only: lets a second local tab on 127.0.0.1 (a second signed-in
  // account, e.g. salesperson + approver) load the dev server's scripts.
  allowedDevOrigins: ["127.0.0.1"],
};

export default nextConfig;
