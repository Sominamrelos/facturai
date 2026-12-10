import { ARCA_QR_BASE_URL, type CbteTipo, type DocTipo, type MonedaId } from "./constants";
import { assertValidCuit } from "./cuit";

/**
 * Payload JSON versión 1 definido en `QRespecificaciones.pdf` de ARCA (RG 4892).
 */
export interface ArcaQrPayload {
  ver: 1;
  /** Formato YYYY-MM-DD */
  fecha: string;
  /** CUIT del emisor (numérico, 11 dígitos) */
  cuit: number;
  ptoVta: number;
  tipoCmp: CbteTipo | number;
  nroCmp: number;
  importe: number;
  moneda: MonedaId;
  ctz: number;
  tipoDocRec?: DocTipo | number;
  nroDocRec?: number;
  /** "E" para CAE, "A" para CAEA */
  tipoCodAut: "E" | "A";
  /** Código de autorización (14 dígitos numéricos) */
  codAut: number;
}

export interface BuildQrInput {
  /** Fecha YYYY-MM-DD o YYYYMMDD */
  fecha: string;
  cuitEmisor: string | number;
  ptoVta: number;
  tipoCmp: CbteTipo | number;
  nroCmp: number;
  importe: number;
  moneda: MonedaId;
  cotizacion: number;
  tipoDocRec?: DocTipo | number;
  nroDocRec?: string | number;
  tipoCodAut?: "E" | "A";
  cae: string;
}

function normalizeQrDate(fecha: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    return fecha;
  }
  if (/^\d{8}$/.test(fecha)) {
    return `${fecha.slice(0, 4)}-${fecha.slice(4, 6)}-${fecha.slice(6, 8)}`;
  }
  throw new Error(`Fecha inválida para QR ARCA (esperado YYYY-MM-DD o YYYYMMDD): "${fecha}"`);
}

export function buildArcaQrPayload(input: BuildQrInput): ArcaQrPayload {
  const cuitDigits = assertValidCuit(input.cuitEmisor);
  if (!/^\d{14}$/.test(input.cae)) {
    throw new Error(`CAE inválido para QR (esperado 14 dígitos): "${input.cae}"`);
  }

  const payload: ArcaQrPayload = {
    ver: 1,
    fecha: normalizeQrDate(input.fecha),
    cuit: Number(cuitDigits),
    ptoVta: input.ptoVta,
    tipoCmp: input.tipoCmp,
    nroCmp: input.nroCmp,
    importe: Number(input.importe.toFixed(2)),
    moneda: input.moneda,
    ctz: Number(input.cotizacion.toFixed(6)),
    tipoCodAut: input.tipoCodAut ?? "E",
    codAut: Number(input.cae),
  };

  if (input.tipoDocRec !== undefined && input.nroDocRec !== undefined) {
    const docNum = Number(String(input.nroDocRec).replace(/[^0-9]/g, "") || "0");
    if (docNum > 0) {
      payload.tipoDocRec = input.tipoDocRec;
      payload.nroDocRec = docNum;
    }
  }

  return payload;
}

/**
 * Construye la URL oficial del código QR de ARCA (`https://www.afip.gob.ar/fe/qr/?p=<base64>`).
 */
export function buildArcaQrUrl(input: BuildQrInput): string {
  const payload = buildArcaQrPayload(input);
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  return `${ARCA_QR_BASE_URL}?p=${encoded}`;
}

/**
 * Decodifica una URL de QR ARCA a su payload JSON (útil para tests y verificación).
 */
export function parseArcaQrUrl(url: string): ArcaQrPayload {
  const parsed = new URL(url);
  const p = parsed.searchParams.get("p");
  if (!p) {
    throw new Error("La URL del QR no contiene el parámetro 'p'");
  }
  return JSON.parse(Buffer.from(p, "base64").toString("utf8")) as ArcaQrPayload;
}
