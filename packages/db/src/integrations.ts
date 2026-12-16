import crypto from "node:crypto";
import type { EmisorProfile } from "@facturai/agent";
import type { CondicionIvaEmisor } from "@facturai/invoicing";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { AuthSessionContext } from "./auth";
import type { FacturaiDb } from "./connection";
import { apiKeys, emisores, usuarios, webhookDeliveries } from "./schema";

export interface ApiKeySummary {
  id: string;
  nombre: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface CreatedApiKey extends ApiKeySummary {
  /** Solo se devuelve una vez al crear la key; en DB solo se almacena el hash SHA-256. */
  rawKey: string;
}

export interface WebhookConfig {
  webhookUrl: string | null;
  hasSecret: boolean;
}

export interface WebhookDeliveryRecord {
  id: string;
  event: string;
  targetUrl: string;
  statusCode: number | null;
  ok: boolean;
  error: string | null;
  createdAt: string;
}

export type OutgoingWebhookEvent = "comprobante.emitido" | "webhook.test";

function hashApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

function mapEmisor(row: typeof emisores.$inferSelect): EmisorProfile {
  return {
    cuit: row.cuit,
    razonSocial: row.razonSocial,
    condicionIva: row.condicionIva as CondicionIvaEmisor,
    condicionIvaLabel: row.condicionIvaLabel,
    ptoVta: row.ptoVta,
    categoriaMonotributo: row.categoriaMonotributo ?? undefined,
    topeAnualMonotributo: row.topeAnualMonotributo ?? undefined,
    domicilio: row.domicilio ?? undefined,
    inicioActividades: row.inicioActividades ?? undefined,
    whatsappPhone: row.whatsappPhone ?? undefined,
  };
}

/**
 * Firma un payload JSON saliente con HMAC-SHA256 (`sha256=<hex>`).
 */
export function signOutgoingWebhook(rawBody: string, secret: string): string {
  const hex = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return `sha256=${hex}`;
}

/**
 * Verifica una firma `X-FacturAI-Signature` en tiempo constante.
 */
export function verifyOutgoingWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) {
    return false;
  }
  const expected = signOutgoingWebhook(rawBody, secret);
  const a = Buffer.from(signatureHeader, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Crea una API Key acotada al `emisorId` para integraciones externas (n8n, scripts, ERP).
 */
export async function createApiKey(
  db: FacturaiDb,
  emisorId: string,
  nombre: string,
): Promise<CreatedApiKey> {
  const cleanName = nombre.trim();
  if (cleanName.length < 2) {
    throw new Error("Ingresá un nombre descriptivo para la API key (ej. n8n producción).");
  }

  const secretPart = crypto.randomBytes(24).toString("base64url");
  const rawKey = `fai_live_${secretPart}`;
  const keyPrefix = `${rawKey.slice(0, 16)}...`;
  const keyHash = hashApiKey(rawKey);

  const [row] = await db
    .insert(apiKeys)
    .values({
      emisorId,
      nombre: cleanName,
      keyPrefix,
      keyHash,
    })
    .returning();

  if (!row) {
    throw new Error("No se pudo crear la API key.");
  }

  return {
    id: row.id,
    nombre: row.nombre,
    keyPrefix: row.keyPrefix,
    lastUsedAt: null,
    createdAt: row.createdAt.toISOString(),
    rawKey,
  };
}

export async function listApiKeys(db: FacturaiDb, emisorId: string): Promise<ApiKeySummary[]> {
  const rows = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.emisorId, emisorId), isNull(apiKeys.revokedAt)))
    .orderBy(desc(apiKeys.createdAt));

  return rows.map((r) => ({
    id: r.id,
    nombre: r.nombre,
    keyPrefix: r.keyPrefix,
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function revokeApiKey(
  db: FacturaiDb,
  emisorId: string,
  keyId: string,
): Promise<boolean> {
  const updated = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(apiKeys.id, keyId),
        eq(apiKeys.emisorId, emisorId),
        isNull(apiKeys.revokedAt),
      ),
    )
    .returning();

  return updated.length > 0;
}

/**
 * Valida un header `Authorization: Bearer fai_live_...` y devuelve el mismo
 * `AuthSessionContext` multi-tenant que usa el navegador.
 */
export async function validateApiKey(
  db: FacturaiDb,
  rawKey: string | undefined,
): Promise<AuthSessionContext | null> {
  if (!rawKey || !rawKey.startsWith("fai_")) {
    return null;
  }

  const keyHash = hashApiKey(rawKey.trim());
  const rows = await db
    .select({
      keyId: apiKeys.id,
      user: usuarios,
      emisor: emisores,
    })
    .from(apiKeys)
    .innerJoin(emisores, eq(apiKeys.emisorId, emisores.id))
    .innerJoin(usuarios, eq(emisores.usuarioId, usuarios.id))
    .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
    .limit(1);

  const hit = rows[0];
  if (!hit) return null;

  await db
    .update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, hit.keyId));

  return {
    user: {
      id: hit.user.id,
      email: hit.user.email,
      nombre: hit.user.nombre,
      plan: hit.user.plan,
    },
    emisorId: hit.emisor.id,
    emisor: mapEmisor(hit.emisor),
  };
}

export async function getWebhookConfig(db: FacturaiDb, emisorId: string): Promise<WebhookConfig> {
  const [row] = await db
    .select({
      webhookUrl: emisores.webhookUrl,
      webhookSecret: emisores.webhookSecret,
    })
    .from(emisores)
    .where(eq(emisores.id, emisorId))
    .limit(1);

  return {
    webhookUrl: row?.webhookUrl ?? null,
    hasSecret: Boolean(row?.webhookSecret),
  };
}

export async function setWebhookConfig(
  db: FacturaiDb,
  emisorId: string,
  input: { webhookUrl: string | null; webhookSecret?: string | null },
): Promise<WebhookConfig> {
  let cleanUrl: string | null = null;
  if (input.webhookUrl && input.webhookUrl.trim()) {
    const raw = input.webhookUrl.trim();
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error("La URL del webhook no es válida (debe empezar con http:// o https://).");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("La URL del webhook debe usar protocolo http:// o https://.");
    }
    cleanUrl = parsed.toString();
  }

  const updateSet: { webhookUrl: string | null; webhookSecret?: string | null } = {
    webhookUrl: cleanUrl,
  };
  if (input.webhookSecret !== undefined) {
    updateSet.webhookSecret = input.webhookSecret?.trim() || null;
  }

  await db.update(emisores).set(updateSet).where(eq(emisores.id, emisorId));
  return getWebhookConfig(db, emisorId);
}

export async function listWebhookDeliveries(
  db: FacturaiDb,
  emisorId: string,
  limit = 15,
): Promise<WebhookDeliveryRecord[]> {
  const rows = await db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.emisorId, emisorId))
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id,
    event: r.event,
    targetUrl: r.targetUrl,
    statusCode: r.statusCode,
    ok: r.ok,
    error: r.error,
    createdAt: r.createdAt.toISOString(),
  }));
}

/**
 * Envía un evento firmado por HTTP POST al webhook configurado del emisor (ej. n8n)
 * y registra el resultado en `webhook_deliveries`.
 * Nunca lanza excepciones hacia el caller para no interrumpir una emisión ya autorizada en ARCA.
 */
export async function dispatchOutgoingWebhook(options: {
  db: FacturaiDb;
  emisorId: string;
  event: OutgoingWebhookEvent;
  payload: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}): Promise<WebhookDeliveryRecord | null> {
  const { db, emisorId, event, payload } = options;
  const fetchImpl = options.fetchImpl ?? fetch;

  const [emisorRow] = await db
    .select({
      webhookUrl: emisores.webhookUrl,
      webhookSecret: emisores.webhookSecret,
    })
    .from(emisores)
    .where(eq(emisores.id, emisorId))
    .limit(1);

  if (!emisorRow?.webhookUrl) {
    return null;
  }

  const envelope = {
    event,
    timestamp: new Date().toISOString(),
    emisorId,
    data: payload,
  };
  const rawBody = JSON.stringify(envelope);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "FacturAI-Webhook/1.0",
    "X-FacturAI-Event": event,
  };
  if (emisorRow.webhookSecret) {
    headers["X-FacturAI-Signature"] = signOutgoingWebhook(rawBody, emisorRow.webhookSecret);
  }

  let statusCode: number | null = null;
  let ok = false;
  let error: string | null = null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const res = await fetchImpl(emisorRow.webhookUrl, {
        method: "POST",
        headers,
        body: rawBody,
        signal: controller.signal,
      });
      statusCode = res.status;
      ok = res.ok;
      if (!res.ok) {
        error = `HTTP ${res.status}`;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    error = err instanceof Error ? err.message : "Error de red enviando webhook";
  }

  const [saved] = await db
    .insert(webhookDeliveries)
    .values({
      emisorId,
      event,
      targetUrl: emisorRow.webhookUrl,
      statusCode,
      ok,
      error,
    })
    .returning();

  return saved
    ? {
        id: saved.id,
        event: saved.event,
        targetUrl: saved.targetUrl,
        statusCode: saved.statusCode,
        ok: saved.ok,
        error: saved.error,
        createdAt: saved.createdAt.toISOString(),
      }
    : null;
}
