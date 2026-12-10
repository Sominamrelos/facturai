import { ArcaError } from "@facturai/arca";
import { InvoicingRuleError } from "@facturai/invoicing";
import { NextResponse } from "next/server";
import { getWorkspaceStore } from "@/lib/store";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const store = getWorkspaceStore();
    const result = await store.confirmarYEmitir(id);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error emitiendo comprobante.";
    const status =
      err instanceof InvoicingRuleError || err instanceof ArcaError ? 422 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
