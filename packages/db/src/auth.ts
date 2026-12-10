import crypto from "node:crypto";
import { promisify } from "node:util";
import type { EmisorProfile } from "@facturai/agent";
import { assertValidCuit } from "@facturai/arca";
import type { CondicionIvaEmisor } from "@facturai/invoicing";
import { and, eq, gt } from "drizzle-orm";
import type { FacturaiDb } from "./connection";
import { emisores, sesiones, usuarios } from "./schema";

const scryptAsync = promisify(crypto.scrypt);
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export const CONDICION_IVA_EMISOR_LABELS: Record<CondicionIvaEmisor, string> = {
  monotributo: "Responsable Monotributo",
  responsable_inscripto: "IVA Responsable Inscripto",
  responsable_inscripto_m: "IVA Responsable Inscripto (M)",
  exento: "IVA Sujeto Exento",
};

/**
 * Topes anuales orientativos de Monotributo (en ARS) — actualizables según tabla vigente de ARCA.
 */
export const TOPES_MONOTRIBUTO_REFERENCIA: Record<string, number> = {
  A: 8_992_597,
  B: 13_175_201,
  C: 18_473_166,
  D: 22_934_610,
  E: 26_977_793,
  F: 33_809_379,
  G: 40_431_835,
  H: 61_344_853,
  I: 68_664_410,
  J: 78_632_948,
  K: 94_805_682,
};

export interface AuthUser {
  id: string;
  email: string;
  nombre: string;
  plan: string;
}

export interface AuthSessionContext {
  user: AuthUser;
  emisorId: string;
  emisor: EmisorProfile;
}

export interface SessionIssued {
  context: AuthSessionContext;
  sessionToken: string;
  expiresAt: Date;
}

export class AuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AuthError";
    this.code = code;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function hashSessionToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function mapEmisorRow(row: typeof emisores.$inferSelect): EmisorProfile {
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

export interface RegisterInput {
  email: string;
  password: string;
  nombre: string;
  cuit: string;
  razonSocial: string;
  condicionIva: CondicionIvaEmisor;
  ptoVta: number;
  categoriaMonotributo?: string;
  domicilio?: string;
}

export class AuthService {
  constructor(private readonly db: FacturaiDb) {}

  async register(input: RegisterInput): Promise<SessionIssued> {
    const email = input.email.trim().toLowerCase();
    if (!email.includes("@")) {
      throw new AuthError("INVALID_EMAIL", "Ingresá un email válido.");
    }
    if (input.password.length < 6) {
      throw new AuthError("WEAK_PASSWORD", "La contraseña debe tener al menos 6 caracteres.");
    }

    let cuitNormalized: string;
    try {
      cuitNormalized = assertValidCuit(input.cuit);
    } catch {
      throw new AuthError(
        "INVALID_CUIT",
        "El CUIT ingresado no es válido (verificá el dígito verificador).",
      );
    }

    const existing = await this.db
      .select({ id: usuarios.id })
      .from(usuarios)
      .where(eq(usuarios.email, email))
      .limit(1);

    if (existing.length > 0) {
      throw new AuthError("EMAIL_EXISTS", "Ya existe una cuenta registrada con ese email.");
    }

    const passwordHash = await hashPassword(input.password);
    const [createdUser] = await this.db
      .insert(usuarios)
      .values({
        email,
        nombre: input.nombre.trim(),
        passwordHash,
        plan: "gratis",
      })
      .returning();

    if (!createdUser) {
      throw new AuthError("REGISTER_FAILED", "No se pudo crear el usuario.");
    }

    const cat =
      input.condicionIva === "monotributo"
        ? (input.categoriaMonotributo?.toUpperCase() || "D")
        : null;
    const tope = cat ? (TOPES_MONOTRIBUTO_REFERENCIA[cat] ?? 22_934_610) : null;

    const [createdEmisor] = await this.db
      .insert(emisores)
      .values({
        usuarioId: createdUser.id,
        cuit: cuitNormalized,
        razonSocial: input.razonSocial.trim() || input.nombre.trim(),
        condicionIva: input.condicionIva,
        condicionIvaLabel: CONDICION_IVA_EMISOR_LABELS[input.condicionIva],
        ptoVta: input.ptoVta,
        categoriaMonotributo: cat,
        topeAnualMonotributo: tope,
        domicilio: input.domicilio?.trim() || null,
      })
      .returning();

    if (!createdEmisor) {
      throw new AuthError("EMISOR_FAILED", "No se pudo crear el perfil fiscal del emisor.");
    }

    return this.createSessionForUser(createdUser, createdEmisor);
  }

  async login(emailRaw: string, password: string): Promise<SessionIssued> {
    const email = emailRaw.trim().toLowerCase();
    const [user] = await this.db
      .select()
      .from(usuarios)
      .where(eq(usuarios.email, email))
      .limit(1);

    if (!user) {
      throw new AuthError("INVALID_CREDENTIALS", "Email o contraseña incorrectos.");
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      throw new AuthError("INVALID_CREDENTIALS", "Email o contraseña incorrectos.");
    }

    const [emisor] = await this.db
      .select()
      .from(emisores)
      .where(eq(emisores.usuarioId, user.id))
      .limit(1);

    if (!emisor) {
      throw new AuthError("NO_EMISOR", "La cuenta no tiene un perfil emisor configurado.");
    }

    return this.createSessionForUser(user, emisor);
  }

  async validateSession(rawToken: string | undefined): Promise<AuthSessionContext | null> {
    if (!rawToken || rawToken.length < 16) return null;
    const tokenHash = hashSessionToken(rawToken);

    const rows = await this.db
      .select({
        user: usuarios,
        emisor: emisores,
      })
      .from(sesiones)
      .innerJoin(usuarios, eq(sesiones.usuarioId, usuarios.id))
      .innerJoin(emisores, eq(emisores.usuarioId, usuarios.id))
      .where(and(eq(sesiones.tokenHash, tokenHash), gt(sesiones.expiresAt, new Date())))
      .limit(1);

    const hit = rows[0];
    if (!hit) return null;

    return {
      user: {
        id: hit.user.id,
        email: hit.user.email,
        nombre: hit.user.nombre,
        plan: hit.user.plan,
      },
      emisorId: hit.emisor.id,
      emisor: mapEmisorRow(hit.emisor),
    };
  }

  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;
    const tokenHash = hashSessionToken(rawToken);
    await this.db.delete(sesiones).where(eq(sesiones.tokenHash, tokenHash));
  }

  private async createSessionForUser(
    user: typeof usuarios.$inferSelect,
    emisor: typeof emisores.$inferSelect,
  ): Promise<SessionIssued> {
    const sessionToken = crypto.randomBytes(32).toString("base64url");
    const tokenHash = hashSessionToken(sessionToken);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

    await this.db.insert(sesiones).values({
      usuarioId: user.id,
      tokenHash,
      expiresAt,
    });

    return {
      sessionToken,
      expiresAt,
      context: {
        user: {
          id: user.id,
          email: user.email,
          nombre: user.nombre,
          plan: user.plan,
        },
        emisorId: emisor.id,
        emisor: mapEmisorRow(emisor),
      },
    };
  }
}
