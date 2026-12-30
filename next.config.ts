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
  // Development only: lets a second local tab on 127.0.0.1 (a second signed-in
  // account, e.g. salesperson + approver) load the dev server's scripts.
  allowedDevOrigins: ["127.0.0.1"],
};

export default nextConfig;
