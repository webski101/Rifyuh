import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/api/**": ["./data/recorded/**"],
    "/": ["./data/recorded/**"],
  },
};

export default nextConfig;
