import { pingDb } from "@facturai/db";
import { NextResponse } from "next/server";
import { getDbHandle, getRuntimeInfo } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [{ db }, runtime] = await Promise.all([getDbHandle(), getRuntimeInfo()]);
    await pingDb(db);

    return NextResponse.json({
      status: "ok",
      db: runtime.dbDriver,
      arcaMode: runtime.arcaMode,
      llmProvider: runtime.llmProvider,
      whatsappConfigured: runtime.whatsappConfigured,
      uptimeSeconds: Math.floor(process.uptime()),
    });
  } catch (err) {
    return NextResponse.json(
      {
        status: "error",
        error: err instanceof Error ? err.message : "Database check failed",
      },
      { status: 503 },
    );
  }
}
