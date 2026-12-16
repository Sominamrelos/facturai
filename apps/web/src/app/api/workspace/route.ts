import { NextResponse } from "next/server";
import { getAuthenticatedContext, getRuntimeInfo } from "@/lib/server";

export async function GET(request: Request) {
  const ctx = await getAuthenticatedContext(request);
  if (!ctx) {
    return NextResponse.json({ error: "No autenticado." }, { status: 401 });
  }

  const [emisor, clientes, comprobantes, resumen, runtime] = await Promise.all([
    ctx.repo.getEmisor(),
    ctx.repo.buscarClientes(""),
    ctx.repo.listarComprobantes({ limite: 50 }),
    ctx.repo.resumenFacturacion("mes_actual"),
    getRuntimeInfo(),
  ]);

  return NextResponse.json({
    user: ctx.session.user,
    emisor,
    clientes,
    comprobantes,
    resumen,
    runtime,
  });
}
