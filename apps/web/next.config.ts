import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  transpilePackages: [
    "@ros/ui",
    "@ros/contracts",
    "@ros/domain",
    "@ros/observability",
    "@ros/providers",
    "@ros/config",
  ],
  poweredByHeader: false,
  reactStrictMode: true,
};

export default nextConfig;
