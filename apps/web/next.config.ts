import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.resolve(import.meta.dirname, "../.."),
  transpilePackages: [
    "@facturai/arca",
    "@facturai/invoicing",
    "@facturai/agent",
    "@facturai/pdf",
    "@facturai/db",
    "@facturai/whatsapp",
  ],
  serverExternalPackages: ["pdfkit", "node-forge", "@electric-sql/pglite", "pg"],
};

export default nextConfig;
