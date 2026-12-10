import type { NextConfig } from "next";

const nextConfig: NextConfig = {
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
