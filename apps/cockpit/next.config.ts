import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  outputFileTracingExcludes: {
    "*": ["**/*.test.*", "**/tests/**"],
  },
  reactStrictMode: true,
  serverExternalPackages: ["pg"],
};

export default nextConfig;
