import https from "node:https";
import { XMLParser } from "fast-xml-parser";
import { ArcaSoapFaultError, ArcaTransportError } from "./errors";

export interface SoapRequest {
  url: string;
  soapAction: string;
  bodyXml: string;
  timeoutMs?: number;
}

export interface SoapResponse {
  statusCode: number;
  rawXml: string;
}

export type SoapTransport = (req: SoapRequest) => Promise<SoapResponse>;

/**
 * Agente HTTPS compartido con `DEFAULT:!DH`.
 *
 * Los servidores productivos de ARCA (`servicios1.afip.gov.ar`) negocian parámetros DH
 * pequeños que OpenSSL 3 / Node 22 rechaza con `ERR_SSL_DH_KEY_TOO_SMALL`.
 * Excluir los ciphers DH clásicos (`!DH`) fuerza ECDHE sin bajar el nivel de seguridad TLS.
 */
const arcaHttpsAgent = new https.Agent({
  keepAlive: true,
  ciphers: "DEFAULT:!DH",
});

export const xmlParser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
});

export function escapeXml(value: string | number | boolean): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function wrapSoapEnvelope(bodyXml: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">',
    "<soapenv:Header/>",
    `<soapenv:Body>${bodyXml}</soapenv:Body>`,
    "</soapenv:Envelope>",
  ].join("");
}

export function defaultSoapTransport(req: SoapRequest): Promise<SoapResponse> {
  const envelope = wrapSoapEnvelope(req.bodyXml);
  const timeoutMs = req.timeoutMs ?? 20_000;
  const parsedUrl = new URL(req.url);

  return new Promise((resolve, reject) => {
    const httpReq = https.request(
      {
        protocol: parsedUrl.protocol,
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || 443,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: "POST",
        agent: arcaHttpsAgent,
        timeout: timeoutMs,
        headers: {
          "Content-Type": "text/xml; charset=utf-8",
          "Content-Length": Buffer.byteLength(envelope, "utf8"),
          SOAPAction: `"${req.soapAction}"`,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const rawXml = Buffer.concat(chunks).toString("utf8");
          resolve({
            statusCode: res.statusCode ?? 0,
            rawXml,
          });
        });
      },
    );

    httpReq.on("timeout", () => {
      httpReq.destroy();
      reject(
        new ArcaTransportError(`Timeout de ${timeoutMs}ms llamando a ${req.url}`, {
          retryable: true,
        }),
      );
    });

    httpReq.on("error", (err) => {
      reject(
        new ArcaTransportError(`Error de red llamando a ${req.url}: ${err.message}`, {
          retryable: true,
          cause: err,
        }),
      );
    });

    httpReq.write(envelope);
    httpReq.end();
  });
}

export async function callSoap<TBody = Record<string, unknown>>(
  req: SoapRequest,
  transport: SoapTransport = defaultSoapTransport,
): Promise<TBody> {
  const response = await transport(req);

  let parsed: Record<string, unknown>;
  try {
    parsed = xmlParser.parse(response.rawXml) as Record<string, unknown>;
  } catch (cause) {
    throw new ArcaTransportError(
      `Respuesta no-XML de ARCA (HTTP ${response.statusCode})`,
      {
        statusCode: response.statusCode,
        retryable: response.statusCode >= 500 || response.statusCode === 0,
        cause,
      },
    );
  }

  const envelope = parsed.Envelope as Record<string, unknown> | undefined;
  const body = envelope?.Body as Record<string, unknown> | undefined;

  if (!body) {
    throw new ArcaTransportError(
      `Respuesta SOAP sin Body de ARCA (HTTP ${response.statusCode})`,
      {
        statusCode: response.statusCode,
        retryable: response.statusCode >= 500,
      },
    );
  }

  const fault = body.Fault as Record<string, unknown> | undefined;
  if (fault) {
    const faultCode = String(fault.faultcode ?? fault.Code ?? "SOAP_FAULT");
    const faultString = String(fault.faultstring ?? fault.Reason ?? "Error SOAP desconocido");
    throw new ArcaSoapFaultError(faultCode, faultString);
  }

  if (response.statusCode >= 400) {
    throw new ArcaTransportError(`ARCA respondió HTTP ${response.statusCode}`, {
      statusCode: response.statusCode,
      retryable: response.statusCode >= 500 || response.statusCode === 429,
    });
  }

  return body as TBody;
}

export function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null || value === "") {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}
