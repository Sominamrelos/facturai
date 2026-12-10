import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@facturai/arca", "@facturai/invoicing", "@facturai/agent", "@facturai/pdf"],
  serverExternalPackages: ["pdfkit", "node-forge"],
};

export default nextConfig;
