import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/server";

export async function GET(request: Request) {
  const ctx = await getAuthenticatedContext(request);
  if (!ctx) {
    return NextResponse.json({ error: "No autenticado." }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const rawPeriodo = searchParams.get("periodo");
  const periodo =
    rawPeriodo === "mes_anterior" || rawPeriodo === "trimestre" || rawPeriodo === "anio"
      ? rawPeriodo
      : "mes_actual";

  const [emisor, resumen] = await Promise.all([
    ctx.repo.getEmisor(),
    ctx.repo.resumenFacturacion(periodo),
  ]);

  return NextResponse.json({
    emisor: {
      cuit: emisor.cuit,
      razonSocial: emisor.razonSocial,
      categoriaMonotributo: emisor.categoriaMonotributo,
      whatsappPhone: emisor.whatsappPhone,
    },
    resumen,
    alertaTope80: (resumen.porcentajeTopeMonotributo ?? 0) >= 80,
  });
}
