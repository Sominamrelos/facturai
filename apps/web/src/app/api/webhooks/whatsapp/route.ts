import {
  handleWhatsAppEvent,
  parseMetaWebhookPayload,
  verifyMetaWebhookChallenge,
  verifyMetaWebhookSignature,
  WhatsAppCloudClient,
} from "@facturai/whatsapp";
import { NextResponse } from "next/server";
import { getDbHandle, getRealArcaClient, getRuntimeInfo } from "@/lib/server";

/**
 * Verificación inicial del Webhook en Meta for Developers (GET).
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const result = verifyMetaWebhookChallenge(searchParams, process.env.WHATSAPP_VERIFY_TOKEN);

  if (!result.ok) {
    return NextResponse.json({ error: result.reason }, { status: result.status });
  }

  return new NextResponse(result.challenge, {
    status: 200,
    headers: { "Content-Type": "text/plain" },
  });
}

/**
 * Recepción de mensajes y botones interactivos desde Meta WhatsApp Cloud API (POST).
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  const appSecret = process.env.WHATSAPP_APP_SECRET;

  if (appSecret) {
    const signature = request.headers.get("x-hub-signature-256");
    if (!verifyMetaWebhookSignature(rawBody, signature, appSecret)) {
      return NextResponse.json({ error: "Firma X-Hub-Signature-256 inválida." }, { status: 401 });
    }
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Payload JSON inválido." }, { status: 400 });
  }

  const events = parseMetaWebhookPayload(payload);
  if (events.length === 0) {
    return NextResponse.json({ ok: true, processed: 0 });
  }

  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!accessToken || !phoneNumberId) {
    return NextResponse.json(
      { error: "Faltan WHATSAPP_ACCESS_TOKEN o WHATSAPP_PHONE_NUMBER_ID en el entorno." },
      { status: 503 },
    );
  }

  const sender = new WhatsAppCloudClient({ accessToken, phoneNumberId });
  const [{ db }, arcaClient, runtime] = await Promise.all([
    getDbHandle(),
    getRealArcaClient(),
    getRuntimeInfo(),
  ]);

  const results = [];
  for (const event of events) {
    const res = await handleWhatsAppEvent({
      event,
      db,
      sender,
      arcaClient,
      isProduction: runtime.arcaMode === "arca-produccion",
    });
    results.push(res);
  }

  return NextResponse.json({ ok: true, processed: results.length, results });
}
