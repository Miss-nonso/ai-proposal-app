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
};

export default nextConfig;
