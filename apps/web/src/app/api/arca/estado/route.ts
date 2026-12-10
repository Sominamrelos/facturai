import { PadronA5Client, Wsfev1Client, type ArcaEnvironment } from "@facturai/arca";
import { NextResponse } from "next/server";
import { getWorkspaceStore } from "@/lib/store";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const envParam = searchParams.get("env");
  const env: ArcaEnvironment = envParam === "produccion" ? "produccion" : "homologacion";

  const startedAt = Date.now();
  const wsfe = new Wsfev1Client({ env, timeoutMs: 12_000 });
  const padron = new PadronA5Client({ env, timeoutMs: 12_000 });
  const store = getWorkspaceStore();

  try {
    const [wsfev1, padronA5, runtime] = await Promise.all([
      wsfe.dummy(),
      padron.dummy(),
      store.getRuntimeInfo(),
    ]);

    return NextResponse.json({
      ok: true,
      env,
      latencyMs: Date.now() - startedAt,
      checkedAt: new Date().toISOString(),
      wsfev1,
      padronA5,
      runtime,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "No se pudo conectar con ARCA.";
    return NextResponse.json(
      {
        ok: false,
        env,
        latencyMs: Date.now() - startedAt,
        checkedAt: new Date().toISOString(),
        error: message,
      },
      { status: 502 },
    );
  }
}
