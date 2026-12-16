import fs from "node:fs/promises";
import path from "node:path";
import { ArcaClient, type ArcaEnvironment } from "@facturai/arca";
import {
  AuthService,
  createFacturaiDb,
  seedDemoAccount,
  TenantFacturaiRepository,
  validateApiKey,
  type AuthSessionContext,
  type DbHandle,
  type FacturaiDb,
} from "@facturai/db";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";

export const SESSION_COOKIE_NAME = "facturai_session";

const globalState = globalThis as unknown as {
  __facturaiDbPromise?: Promise<DbHandle>;
  __facturaiArcaPromise?: Promise<ArcaClient | null>;
};

export async function getDbHandle(): Promise<DbHandle> {
  if (!globalState.__facturaiDbPromise) {
    globalState.__facturaiDbPromise = (async () => {
      const pgliteDir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), ".data/pglite");
      const handle = await createFacturaiDb({ pgliteDataDir: pgliteDir });
      await seedDemoAccount(handle.db);
      return handle;
    })();
  }
  return globalState.__facturaiDbPromise;
}

export async function getAuthService(): Promise<AuthService> {
  const { db } = await getDbHandle();
  return new AuthService(db);
}

export async function getRealArcaClient(): Promise<ArcaClient | null> {
  if (!globalState.__facturaiArcaPromise) {
    globalState.__facturaiArcaPromise = (async () => {
      const cuit = process.env.ARCA_CUIT;
      if (!cuit) return null;

      const env = (process.env.ARCA_ENV as ArcaEnvironment | undefined) ?? "homologacion";
      const rootDir = path.resolve(process.cwd(), "../..");
      const cacheDir = path.resolve(
        /*turbopackIgnore: true*/ rootDir,
        process.env.ARCA_TICKET_CACHE_DIR ?? ".arca-cache",
      );

      // Opción 1: certificado y clave por variables de entorno Base64 (ideal para PaaS / Docker secrets)
      const certB64 = process.env.ARCA_CERT_PEM_BASE64;
      const keyB64 = process.env.ARCA_KEY_PEM_BASE64;
      if (certB64 && keyB64) {
        return new ArcaClient({
          env,
          cuit,
          credentials: {
            certPem: Buffer.from(certB64, "base64").toString("utf8"),
            keyPem: Buffer.from(keyB64, "base64").toString("utf8"),
          },
          ticketCacheDir: cacheDir,
        });
      }

      // Opción 2: rutas a archivos PEM en disco / volumen montado
      const certPath = process.env.ARCA_CERT_PATH;
      const keyPath = process.env.ARCA_KEY_PATH;
      if (!certPath || !keyPath) return null;

      const resolvedCert = path.resolve(/*turbopackIgnore: true*/ rootDir, certPath);
      const resolvedKey = path.resolve(/*turbopackIgnore: true*/ rootDir, keyPath);

      try {
        await Promise.all([fs.access(resolvedCert), fs.access(resolvedKey)]);
      } catch {
        return null;
      }

      return ArcaClient.fromFiles({
        env,
        cuit,
        certPath: resolvedCert,
        keyPath: resolvedKey,
        ticketCacheDir: cacheDir,
      });
    })();
  }
  return globalState.__facturaiArcaPromise;
}

export interface RuntimeInfo {
  arcaMode: "arca-homologacion" | "arca-produccion" | "sandbox-demo";
  llmConfigured: boolean;
  llmProvider: string;
  dbDriver: "postgres" | "pglite";
  whatsappConfigured: boolean;
}

export async function getRuntimeInfo(): Promise<RuntimeInfo> {
  const [handle, real] = await Promise.all([getDbHandle(), getRealArcaClient()]);
  const arcaMode = real
    ? real.env === "produccion"
      ? "arca-produccion"
      : "arca-homologacion"
    : "sandbox-demo";

  const llmProvider = process.env.GOOGLE_GENERATIVE_AI_API_KEY
    ? "Gemini"
    : process.env.OPENAI_API_KEY
      ? "OpenAI"
      : process.env.ANTHROPIC_API_KEY
        ? "Claude"
        : process.env.GROQ_API_KEY
          ? "Meta Llama (Groq)"
          : "Demo local";

  return {
    arcaMode,
    llmConfigured: llmProvider !== "Demo local",
    llmProvider,
    dbDriver: handle.driver,
    whatsappConfigured: Boolean(
      process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID,
    ),
  };
}

export async function getCurrentSession(): Promise<AuthSessionContext | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  const auth = await getAuthService();
  return auth.validateSession(token);
}

export async function getAuthenticatedContext(request?: Request): Promise<{
  session: AuthSessionContext;
  repo: TenantFacturaiRepository;
  db: FacturaiDb;
  authMethod: "session" | "api-key";
} | null> {
  const [{ db }, arcaClient] = await Promise.all([getDbHandle(), getRealArcaClient()]);

  // 1. Autenticación por API Key (Authorization: Bearer fai_... o X-API-Key) para n8n / integraciones
  if (request) {
    const authHeader = request.headers.get("authorization");
    const bearer = authHeader?.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : undefined;
    const rawKey = bearer ?? request.headers.get("x-api-key")?.trim();

    if (rawKey) {
      const apiSession = await validateApiKey(db, rawKey);
      if (!apiSession) return null;
      return {
        session: apiSession,
        db,
        authMethod: "api-key",
        repo: new TenantFacturaiRepository({
          db,
          emisorId: apiSession.emisorId,
          arcaClient,
        }),
      };
    }
  }

  // 2. Autenticación por cookie HttpOnly de navegador
  const session = await getCurrentSession();
  if (!session) return null;

  const repo = new TenantFacturaiRepository({
    db,
    emisorId: session.emisorId,
    arcaClient,
  });

  return { session, repo, db, authMethod: "session" };
}

export function attachSessionCookie(
  response: NextResponse,
  sessionToken: string,
  expiresAt: Date,
  request?: Request,
): NextResponse {
  const isHttps = request
    ? request.url.startsWith("https://") ||
      request.headers.get("x-forwarded-proto") === "https"
    : process.env.NODE_ENV === "production";

  response.cookies.set(SESSION_COOKIE_NAME, sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: isHttps,
    expires: expiresAt,
  });
  return response;
}

export function clearSessionCookie(response: NextResponse): NextResponse {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
