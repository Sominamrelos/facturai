import crypto from "node:crypto";
import type { WhatsAppInboundEvent } from "./types";

/**
 * Verifica el desafío GET de suscripción del webhook de Meta WhatsApp Cloud API.
 */
export function verifyMetaWebhookChallenge(
  searchParams: URLSearchParams,
  expectedVerifyToken: string | undefined,
): { ok: true; challenge: string } | { ok: false; status: number; reason: string } {
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (!expectedVerifyToken) {
    return { ok: false, status: 503, reason: "WHATSAPP_VERIFY_TOKEN no está configurado." };
  }
  if (mode !== "subscribe" || !challenge || !token) {
    return { ok: false, status: 400, reason: "Parámetros hub.* faltantes o inválidos." };
  }

  const a = Buffer.from(token);
  const b = Buffer.from(expectedVerifyToken);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 403, reason: "Verify token inválido." };
  }

  return { ok: true, challenge };
}

/**
 * Verifica la firma HMAC-SHA256 `X-Hub-Signature-256` enviada por Meta en cada POST del webhook.
 * Usa comparación en tiempo constante (`crypto.timingSafeEqual`).
 */
export function verifyMetaWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | null | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) {
    return false;
  }
  const providedHex = signatureHeader.slice("sha256=".length).trim();
  const expectedHex = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");

  const providedBuf = Buffer.from(providedHex, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

interface RawMetaWebhook {
  object?: string;
  entry?: Array<{
    changes?: Array<{
      field?: string;
      value?: {
        contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
        messages?: Array<{
          id?: string;
          from?: string;
          timestamp?: string;
          type?: string;
          text?: { body?: string };
          interactive?: {
            type?: string;
            button_reply?: { id?: string; title?: string };
          };
        }>;
      };
    }>;
  }>;
}

/**
 * Extrae mensajes de texto y respuestas de botones interactivos del payload oficial de Meta Cloud API.
 * Ignora callbacks de estado (`statuses`) u otros eventos sin mensajes entrantes.
 */
export function parseMetaWebhookPayload(payload: unknown): WhatsAppInboundEvent[] {
  const data = payload as RawMetaWebhook | null;
  if (!data || !Array.isArray(data.entry)) {
    return [];
  }

  const events: WhatsAppInboundEvent[] = [];

  for (const entry of data.entry) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      if (!value || !Array.isArray(value.messages)) continue;

      const nameByWaId = new Map<string, string>();
      for (const c of value.contacts ?? []) {
        if (c.wa_id && c.profile?.name) {
          nameByWaId.set(c.wa_id, c.profile.name);
        }
      }

      for (const msg of value.messages) {
        if (!msg.id || !msg.from) continue;
        const profileName = nameByWaId.get(msg.from);
        const timestamp = msg.timestamp ?? String(Math.floor(Date.now() / 1000));

        if (msg.type === "text" && msg.text?.body?.trim()) {
          events.push({
            kind: "text",
            messageId: msg.id,
            from: msg.from,
            profileName,
            text: msg.text.body.trim(),
            timestamp,
          });
        } else if (
          msg.type === "interactive" &&
          msg.interactive?.type === "button_reply" &&
          msg.interactive.button_reply?.id
        ) {
          events.push({
            kind: "button_reply",
            messageId: msg.id,
            from: msg.from,
            profileName,
            buttonId: msg.interactive.button_reply.id,
            buttonTitle: msg.interactive.button_reply.title ?? "",
            timestamp,
          });
        }
      }
    }
  }

  return events;
}
