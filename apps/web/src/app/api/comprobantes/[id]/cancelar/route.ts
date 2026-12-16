import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/server";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await getAuthenticatedContext(request);
    if (!ctx) {
      return NextResponse.json({ error: "No autenticado." }, { status: 401 });
    }

    const { id } = await context.params;
    const comprobante = await ctx.repo.cancelarBorrador(id);
    return NextResponse.json({ comprobante });
  } catch (err) {
    const message = err instanceof Error ? err.message : "No se pudo cancelar el borrador.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
