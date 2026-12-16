import { dispatchOutgoingWebhook } from "@facturai/db";
import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/server";

export async function POST(request: Request) {
  const ctx = await getAuthenticatedContext(request);
  if (!ctx) {
    return NextResponse.json({ error: "No autenticado." }, { status: 401 });
  }

  const emisor = await ctx.repo.getEmisor();
  const delivery = await dispatchOutgoingWebhook({
    db: ctx.db,
    emisorId: ctx.session.emisorId,
    event: "webhook.test",
    payload: {
      message: "Evento de prueba enviado desde FacturAI hacia n8n.",
      cuitEmisor: emisor.cuit,
      razonSocial: emisor.razonSocial,
      ptoVta: emisor.ptoVta,
    },
  });

  if (!delivery) {
    return NextResponse.json(
      { error: "Primero guardá una URL de webhook antes de probar el envío." },
      { status: 400 },
    );
  }

  return NextResponse.json({ delivery });
}
