import { NextResponse } from "next/server";
import { getWorkspaceStore } from "@/lib/store";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const store = getWorkspaceStore();
    const comprobante = await store.cancelarBorrador(id);
    return NextResponse.json({ comprobante });
  } catch (err) {
    const message = err instanceof Error ? err.message : "No se pudo cancelar el borrador.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
