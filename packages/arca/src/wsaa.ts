import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import forge from "node-forge";
import {
  ARCA_ENDPOINTS,
  type ArcaEnvironment,
  type ArcaServiceName,
} from "./constants";
import { ArcaError } from "./errors";
import {
  callSoap,
  defaultSoapTransport,
  escapeXml,
  xmlParser,
  type SoapTransport,
} from "./soap";

export interface WsaaCredentials {
  /** Certificado X.509 en formato PEM */
  certPem: string;
  /** Clave privada RSA en formato PEM */
  keyPem: string;
  /** Passphrase opcional si la clave privada está encriptada */
  keyPassphrase?: string;
}

export interface AccessTicket {
  service: ArcaServiceName;
  token: string;
  sign: string;
  generationTime: string;
  expirationTime: string;
}

export interface TicketCache {
  get(key: string): Promise<AccessTicket | null>;
  set(key: string, ticket: AccessTicket): Promise<void>;
  delete(key: string): Promise<void>;
}

export class MemoryTicketCache implements TicketCache {
  private readonly store = new Map<string, AccessTicket>();

  async get(key: string): Promise<AccessTicket | null> {
    return this.store.get(key) ?? null;
  }

  async set(key: string, ticket: AccessTicket): Promise<void> {
    this.store.set(key, ticket);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

export class FileTicketCache implements TicketCache {
  constructor(private readonly dir: string) {}

  private filePath(key: string): string {
    const safe = key.replace(/[^a-zA-Z0-9._-]/g, "_");
    return path.join(this.dir, `ta-${safe}.json`);
  }

  async get(key: string): Promise<AccessTicket | null> {
    try {
      const raw = await fs.readFile(this.filePath(key), "utf8");
      const parsed = JSON.parse(raw) as AccessTicket;
      if (parsed?.token && parsed?.sign && parsed?.expirationTime) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  async set(key: string, ticket: AccessTicket): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(this.filePath(key), JSON.stringify(ticket, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  async delete(key: string): Promise<void> {
    await fs.rm(this.filePath(key), { force: true });
  }
}

/**
 * Formatea una fecha en ISO-8601 con offset fijo -03:00 (hora oficial argentina),
 * formato recomendado por la especificación de WSAA.
 */
export function formatArgentinaIso(date: Date): string {
  const arMs = date.getTime() - 3 * 60 * 60 * 1000;
  const d = new Date(arMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}-03:00`
  );
}

/**
 * Genera el XML del Ticket de Requerimiento de Acceso (TRA) para WSAA.
 */
export function buildTraXml(
  service: ArcaServiceName,
  options?: { now?: Date; skewSeconds?: number; ttlSeconds?: number },
): string {
  const now = options?.now ?? new Date();
  const skewMs = (options?.skewSeconds ?? 60) * 1000;
  const ttlMs = (options?.ttlSeconds ?? 600) * 1000;

  const uniqueId = Math.floor(now.getTime() / 1000);
  const generationTime = formatArgentinaIso(new Date(now.getTime() - skewMs));
  const expirationTime = formatArgentinaIso(new Date(now.getTime() + ttlMs));

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<loginTicketRequest version="1.0">',
    "<header>",
    `<uniqueId>${uniqueId}</uniqueId>`,
    `<generationTime>${generationTime}</generationTime>`,
    `<expirationTime>${expirationTime}</expirationTime>`,
    "</header>",
    `<service>${escapeXml(service)}</service>`,
    "</loginTicketRequest>",
  ].join("");
}

/**
 * Firma el TRA como CMS/PKCS#7 SignedData (DER no-detached) codificado en Base64.
 * Implementado en JS puro con `node-forge` para no depender del binario `openssl`.
 */
export function signTraCmsBase64(
  traXml: string,
  credentials: WsaaCredentials,
  now: Date = new Date(),
): string {
  const cert = forge.pki.certificateFromPem(credentials.certPem);
  const privateKey = credentials.keyPassphrase
    ? forge.pki.decryptRsaPrivateKey(credentials.keyPem, credentials.keyPassphrase)
    : forge.pki.privateKeyFromPem(credentials.keyPem);

  if (!privateKey) {
    throw new ArcaError("No se pudo leer la clave privada PEM (verificá el archivo o passphrase)");
  }

  const OID_SHA256 = forge.pki.oids.sha256 ?? "2.16.840.1.101.3.4.2.1";
  const OID_CONTENT_TYPE = forge.pki.oids.contentType ?? "1.2.840.113549.1.9.3";
  const OID_DATA = forge.pki.oids.data ?? "1.2.840.113549.1.7.1";
  const OID_MESSAGE_DIGEST = forge.pki.oids.messageDigest ?? "1.2.840.113549.1.9.4";
  const OID_SIGNING_TIME = forge.pki.oids.signingTime ?? "1.2.840.113549.1.9.5";

  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(traXml, "utf8");
  p7.addCertificate(cert);
  p7.addSigner({
    key: privateKey,
    certificate: cert,
    digestAlgorithm: OID_SHA256,
    authenticatedAttributes: [
      {
        type: OID_CONTENT_TYPE,
        value: OID_DATA,
      },
      {
        type: OID_MESSAGE_DIGEST,
      },
      {
        type: OID_SIGNING_TIME,
        value: now.toISOString(),
      },
    ],
  });
  p7.sign();

  const derBytes = forge.asn1.toDer(p7.toAsn1()).getBytes();
  return Buffer.from(derBytes, "binary").toString("base64");
}

export function isTicketValid(
  ticket: AccessTicket,
  options?: { now?: Date; renewBeforeMs?: number },
): boolean {
  const nowMs = (options?.now ?? new Date()).getTime();
  const marginMs = options?.renewBeforeMs ?? 5 * 60 * 1000;
  const expiresMs = Date.parse(ticket.expirationTime);
  if (Number.isNaN(expiresMs)) {
    return false;
  }
  return expiresMs - nowMs > marginMs;
}

export interface WsaaClientOptions {
  env: ArcaEnvironment;
  credentials: WsaaCredentials;
  cache?: TicketCache;
  transport?: SoapTransport;
  endpoint?: string;
  renewBeforeMs?: number;
  timeoutMs?: number;
}

export class WsaaClient {
  private readonly env: ArcaEnvironment;
  private readonly credentials: WsaaCredentials;
  private readonly cache: TicketCache;
  private readonly transport: SoapTransport;
  private readonly endpoint: string;
  private readonly renewBeforeMs: number;
  private readonly timeoutMs?: number;
  private readonly certFingerprint: string;
  private readonly inFlight = new Map<string, Promise<AccessTicket>>();

  constructor(options: WsaaClientOptions) {
    this.env = options.env;
    this.credentials = options.credentials;
    this.cache = options.cache ?? new MemoryTicketCache();
    this.transport = options.transport ?? defaultSoapTransport;
    this.endpoint = options.endpoint ?? ARCA_ENDPOINTS[options.env].wsaa;
    this.renewBeforeMs = options.renewBeforeMs ?? 5 * 60 * 1000;
    this.timeoutMs = options.timeoutMs;
    this.certFingerprint = crypto
      .createHash("sha256")
      .update(options.credentials.certPem)
      .digest("hex")
      .slice(0, 12);
  }

  private cacheKey(service: ArcaServiceName): string {
    return `${this.env}_${service}_${this.certFingerprint}`;
  }

  /**
   * Obtiene un Ticket de Acceso (token + sign) válido para el servicio indicado.
   * Reutiliza el caché y deduplica pedidos concurrentes para evitar `coe.alreadyAuthenticated`.
   */
  async getTicket(
    service: ArcaServiceName,
    options?: { forceRefresh?: boolean },
  ): Promise<AccessTicket> {
    const key = this.cacheKey(service);

    if (!options?.forceRefresh) {
      const cached = await this.cache.get(key);
      if (cached && isTicketValid(cached, { renewBeforeMs: this.renewBeforeMs })) {
        return cached;
      }
    }

    const pending = this.inFlight.get(key);
    if (pending) {
      return pending;
    }

    const promise = this.requestNewTicket(service)
      .then(async (ticket) => {
        await this.cache.set(key, ticket);
        return ticket;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  async invalidateTicket(service: ArcaServiceName): Promise<void> {
    await this.cache.delete(this.cacheKey(service));
  }

  private async requestNewTicket(service: ArcaServiceName): Promise<AccessTicket> {
    const traXml = buildTraXml(service);
    const cmsBase64 = signTraCmsBase64(traXml, this.credentials);

    const bodyXml =
      '<loginCms xmlns="http://wsaa.view.sua.dvadac.desein.afip.gov">' +
      `<in0>${cmsBase64}</in0>` +
      "</loginCms>";

    const body = await callSoap<{
      loginCmsResponse?: { loginCmsReturn?: string };
    }>(
      {
        url: this.endpoint,
        soapAction: "",
        bodyXml,
        timeoutMs: this.timeoutMs,
      },
      this.transport,
    );

    const rawReturn = body.loginCmsResponse?.loginCmsReturn;
    if (!rawReturn) {
      throw new ArcaError("WSAA no devolvió loginCmsReturn en la respuesta");
    }

    const ticketDoc = xmlParser.parse(rawReturn) as {
      loginTicketResponse?: {
        header?: { generationTime?: string; expirationTime?: string };
        credentials?: { token?: string; sign?: string };
      };
    };

    const header = ticketDoc.loginTicketResponse?.header;
    const creds = ticketDoc.loginTicketResponse?.credentials;

    if (!creds?.token || !creds?.sign || !header?.expirationTime) {
      throw new ArcaError("Respuesta loginTicketResponse incompleta de WSAA");
    }

    return {
      service,
      token: creds.token,
      sign: creds.sign,
      generationTime: header.generationTime ?? new Date().toISOString(),
      expirationTime: header.expirationTime,
    };
  }
}
