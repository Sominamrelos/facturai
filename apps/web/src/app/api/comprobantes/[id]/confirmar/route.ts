import { ArcaError } from "@facturai/arca";
import { InvoicingRuleError } from "@facturai/invoicing";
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
    const result = await ctx.repo.confirmarYEmitir(id);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error emitiendo comprobante.";
    const status =
      err instanceof InvoicingRuleError || err instanceof ArcaError ? 422 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
