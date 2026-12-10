import { NextResponse } from "next/server";
import { getWorkspaceStore } from "@/lib/store";

export async function GET() {
  const store = getWorkspaceStore();
  const [emisor, clientes, comprobantes, resumen, runtime] = await Promise.all([
    store.getEmisor(),
    store.buscarClientes(""),
    store.listarComprobantes({ limite: 50 }),
    store.resumenFacturacion("mes_actual"),
    store.getRuntimeInfo(),
  ]);

  return NextResponse.json({
    emisor,
    clientes,
    comprobantes,
    resumen,
    runtime,
  });
}
