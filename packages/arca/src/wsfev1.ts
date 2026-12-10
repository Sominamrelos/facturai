import {
  ARCA_ENDPOINTS,
  type AlicuotaIvaId,
  type ArcaEnvironment,
  type CbteTipo,
  type Concepto,
  type CondicionIvaReceptorId,
  type DocTipo,
  type MonedaId,
} from "./constants";
import { assertValidCuit } from "./cuit";
import { ArcaError, ArcaValidationError, enrichArcaIssue, type ArcaIssue } from "./errors";
import {
  asArray,
  callSoap,
  defaultSoapTransport,
  escapeXml,
  type SoapTransport,
} from "./soap";

const WSFE_NS = "http://ar.gov.afip.dif.FEV1/";

export interface FeAuth {
  token: string;
  sign: string;
  cuit: string;
}

export interface DummyStatus {
  appServer: string;
  dbServer: string;
  authServer: string;
}

export interface CbteAsocInput {
  tipo: CbteTipo | number;
  ptoVta: number;
  nro: number;
  cuit?: string;
  /** Formato YYYYMMDD */
  cbteFch?: string;
}

export interface AlicIvaInput {
  id: AlicuotaIvaId | number;
  baseImp: number;
  importe: number;
}

export interface TributoInput {
  id: number;
  desc?: string;
  baseImp: number;
  alic: number;
  importe: number;
}

export interface OpcionalInput {
  id: string;
  valor: string;
}

export interface FecaedetInput {
  concepto: Concepto;
  docTipo: DocTipo;
  docNro: number | string;
  cbteDesde: number;
  cbteHasta: number;
  /** Fecha del comprobante en formato YYYYMMDD */
  cbteFch: string;
  impTotal: number;
  impTotConc: number;
  impNeto: number;
  impOpEx: number;
  impTrib: number;
  impIVA: number;
  /** Obligatorio si concepto es 2 (Servicios) o 3 (Productos y Servicios). YYYYMMDD */
  fchServDesde?: string;
  /** Obligatorio si concepto es 2 o 3. YYYYMMDD */
  fchServHasta?: string;
  /** Obligatorio si concepto es 2 o 3. YYYYMMDD */
  fchVtoPago?: string;
  monId: MonedaId;
  monCotiz: number;
  /** "S" | "N" para operaciones en moneda extranjera que se cancelan en la misma moneda */
  canMisMonExt?: "S" | "N";
  /** Obligatorio en WSFEv1 conforme RG 5616 */
  condicionIvaReceptorId: CondicionIvaReceptorId | number;
  cbtesAsoc?: CbteAsocInput[];
  tributos?: TributoInput[];
  iva?: AlicIvaInput[];
  opcionales?: OpcionalInput[];
}

export interface SolicitarCaeInput {
  ptoVta: number;
  cbteTipo: CbteTipo | number;
  detalles: FecaedetInput[];
}

export interface CaeDetalleResult {
  concepto: number;
  docTipo: number;
  docNro: string;
  cbteDesde: number;
  cbteHasta: number;
  cbteFch: string;
  resultado: "A" | "R" | "P" | string;
  cae: string;
  caeFchVto: string;
  observaciones: ArcaIssue[];
}

export interface SolicitarCaeResult {
  cuit: string;
  ptoVta: number;
  cbteTipo: number;
  fchProceso: string;
  resultado: "A" | "R" | "P" | string;
  reproceso: string;
  detalles: CaeDetalleResult[];
  observaciones: ArcaIssue[];
  errores: ArcaIssue[];
  eventos: ArcaIssue[];
}

export interface ComprobanteConsultado {
  ptoVta: number;
  cbteTipo: number;
  cbteDesde: number;
  cbteHasta: number;
  cbteFch: string;
  concepto: number;
  docTipo: number;
  docNro: string;
  impTotal: number;
  impNeto: number;
  impIVA: number;
  monId: string;
  monCotiz: number;
  resultado: string;
  codAutorizacion: string;
  emisionTipo: string;
  fchVto: string;
  fchProceso: string;
  observaciones: ArcaIssue[];
}

export interface PuntoVentaInfo {
  nro: number;
  emisionTipo: string;
  bloqueado: boolean;
  fchBaja?: string;
}

export interface CondicionIvaReceptorInfo {
  id: number;
  desc: string;
  cmpClase: string;
}

export interface CotizacionInfo {
  monId: string;
  monCotiz: number;
  fchCotiz: string;
}

function authXml(auth: FeAuth): string {
  const cuit = assertValidCuit(auth.cuit);
  return (
    "<Auth>" +
    `<Token>${escapeXml(auth.token)}</Token>` +
    `<Sign>${escapeXml(auth.sign)}</Sign>` +
    `<Cuit>${cuit}</Cuit>` +
    "</Auth>"
  );
}

function formatAmount(n: number): string {
  return Number(n.toFixed(2)).toString();
}

function formatRate(n: number): string {
  return Number(n.toFixed(6)).toString();
}

function tagIf(name: string, value: string | number | undefined): string {
  if (value === undefined || value === "") {
    return "";
  }
  return `<${name}>${escapeXml(value)}</${name}>`;
}

/**
 * Serializa un FECAEDetRequest respetando exactamente el orden de secuencia del WSDL de WSFEv1.
 */
export function buildFecaeDetXml(d: FecaedetInput): string {
  const cbtesAsocXml =
    d.cbtesAsoc && d.cbtesAsoc.length > 0
      ? "<CbtesAsoc>" +
        d.cbtesAsoc
          .map(
            (c) =>
              "<CbteAsoc>" +
              `<Tipo>${c.tipo}</Tipo>` +
              `<PtoVta>${c.ptoVta}</PtoVta>` +
              `<Nro>${c.nro}</Nro>` +
              (c.cuit ? `<Cuit>${assertValidCuit(c.cuit)}</Cuit>` : "") +
              tagIf("CbteFch", c.cbteFch) +
              "</CbteAsoc>",
          )
          .join("") +
        "</CbtesAsoc>"
      : "";

  const tributosXml =
    d.tributos && d.tributos.length > 0
      ? "<Tributos>" +
        d.tributos
          .map(
            (t) =>
              "<Tributo>" +
              `<Id>${t.id}</Id>` +
              tagIf("Desc", t.desc) +
              `<BaseImp>${formatAmount(t.baseImp)}</BaseImp>` +
              `<Alic>${formatAmount(t.alic)}</Alic>` +
              `<Importe>${formatAmount(t.importe)}</Importe>` +
              "</Tributo>",
          )
          .join("") +
        "</Tributos>"
      : "";

  const ivaXml =
    d.iva && d.iva.length > 0
      ? "<Iva>" +
        d.iva
          .map(
            (a) =>
              "<AlicIva>" +
              `<Id>${a.id}</Id>` +
              `<BaseImp>${formatAmount(a.baseImp)}</BaseImp>` +
              `<Importe>${formatAmount(a.importe)}</Importe>` +
              "</AlicIva>",
          )
          .join("") +
        "</Iva>"
      : "";

  const opcionalesXml =
    d.opcionales && d.opcionales.length > 0
      ? "<Opcionales>" +
        d.opcionales
          .map(
            (o) =>
              "<Opcional>" +
              `<Id>${escapeXml(o.id)}</Id>` +
              `<Valor>${escapeXml(o.valor)}</Valor>` +
              "</Opcional>",
          )
          .join("") +
        "</Opcionales>"
      : "";

  return [
    "<FECAEDetRequest>",
    `<Concepto>${d.concepto}</Concepto>`,
    `<DocTipo>${d.docTipo}</DocTipo>`,
    `<DocNro>${String(d.docNro).replace(/[^0-9]/g, "") || "0"}</DocNro>`,
    `<CbteDesde>${d.cbteDesde}</CbteDesde>`,
    `<CbteHasta>${d.cbteHasta}</CbteHasta>`,
    `<CbteFch>${escapeXml(d.cbteFch)}</CbteFch>`,
    `<ImpTotal>${formatAmount(d.impTotal)}</ImpTotal>`,
    `<ImpTotConc>${formatAmount(d.impTotConc)}</ImpTotConc>`,
    `<ImpNeto>${formatAmount(d.impNeto)}</ImpNeto>`,
    `<ImpOpEx>${formatAmount(d.impOpEx)}</ImpOpEx>`,
    `<ImpTrib>${formatAmount(d.impTrib)}</ImpTrib>`,
    `<ImpIVA>${formatAmount(d.impIVA)}</ImpIVA>`,
    tagIf("FchServDesde", d.fchServDesde),
    tagIf("FchServHasta", d.fchServHasta),
    tagIf("FchVtoPago", d.fchVtoPago),
    `<MonId>${escapeXml(d.monId)}</MonId>`,
    `<MonCotiz>${formatRate(d.monCotiz)}</MonCotiz>`,
    tagIf("CanMisMonExt", d.canMisMonExt),
    `<CondicionIVAReceptorId>${d.condicionIvaReceptorId}</CondicionIVAReceptorId>`,
    cbtesAsocXml,
    tributosXml,
    ivaXml,
    opcionalesXml,
    "</FECAEDetRequest>",
  ].join("");
}

type RawCodeMsg = { Code?: string | number; Msg?: string };

function parseIssues(container: Record<string, unknown> | undefined, itemKey: string): ArcaIssue[] {
  if (!container) return [];
  return asArray(container[itemKey] as RawCodeMsg | RawCodeMsg[] | undefined).map((item) =>
    enrichArcaIssue(Number(item.Code ?? 0), String(item.Msg ?? "")),
  );
}

export interface Wsfev1ClientOptions {
  env: ArcaEnvironment;
  transport?: SoapTransport;
  endpoint?: string;
  timeoutMs?: number;
}

export class Wsfev1Client {
  private readonly endpoint: string;
  private readonly transport: SoapTransport;
  private readonly timeoutMs?: number;

  constructor(options: Wsfev1ClientOptions) {
    this.endpoint = options.endpoint ?? ARCA_ENDPOINTS[options.env].wsfev1;
    this.transport = options.transport ?? defaultSoapTransport;
    this.timeoutMs = options.timeoutMs;
  }

  private async invoke<T>(operation: string, innerXml: string): Promise<T> {
    const bodyXml = `<${operation} xmlns="${WSFE_NS}">${innerXml}</${operation}>`;
    const body = await callSoap<Record<string, unknown>>(
      {
        url: this.endpoint,
        soapAction: `${WSFE_NS}${operation}`,
        bodyXml,
        timeoutMs: this.timeoutMs,
      },
      this.transport,
    );

    const responseKey = `${operation}Response`;
    const resultKey = `${operation}Result`;
    const resp = body[responseKey] as Record<string, unknown> | undefined;
    if (!resp || resp[resultKey] === undefined) {
      throw new ArcaError(`Respuesta WSFEv1 inesperada para ${operation}`);
    }
    return resp[resultKey] as T;
  }

  /**
   * Verifica el estado de los servidores de ARCA WSFEv1 (no requiere autenticación).
   */
  async dummy(): Promise<DummyStatus> {
    const res = await this.invoke<{
      AppServer?: string;
      DbServer?: string;
      AuthServer?: string;
    }>("FEDummy", "");

    return {
      appServer: String(res.AppServer ?? "UNKNOWN"),
      dbServer: String(res.DbServer ?? "UNKNOWN"),
      authServer: String(res.AuthServer ?? "UNKNOWN"),
    };
  }

  /**
   * Devuelve el número del último comprobante autorizado para un punto de venta y tipo.
   */
  async ultimoAutorizado(
    auth: FeAuth,
    ptoVta: number,
    cbteTipo: CbteTipo | number,
  ): Promise<number> {
    const res = await this.invoke<{
      CbteNro?: string;
      Errors?: Record<string, unknown>;
    }>(
      "FECompUltimoAutorizado",
      `${authXml(auth)}<PtoVta>${ptoVta}</PtoVta><CbteTipo>${cbteTipo}</CbteTipo>`,
    );

    const errors = parseIssues(res.Errors, "Err");
    if (errors.length > 0) {
      throw new ArcaValidationError(
        `Error en FECompUltimoAutorizado: ${errors.map((e) => `[${e.code}] ${e.message}`).join("; ")}`,
        errors,
      );
    }

    return Number(res.CbteNro ?? 0);
  }

  /**
   * Solicita autorización de CAE (`FECAESolicitar`).
   * Si ARCA devuelve errores o rechaza un comprobante, lanza `ArcaValidationError`
   * a menos que `throwOnRejection` sea `false`.
   */
  async solicitarCae(
    auth: FeAuth,
    input: SolicitarCaeInput,
    options?: { throwOnRejection?: boolean },
  ): Promise<SolicitarCaeResult> {
    if (input.detalles.length === 0) {
      throw new ArcaError("FECAESolicitar requiere al menos un detalle de comprobante");
    }

    const innerXml =
      authXml(auth) +
      "<FeCAEReq>" +
      "<FeCabReq>" +
      `<CantReg>${input.detalles.length}</CantReg>` +
      `<PtoVta>${input.ptoVta}</PtoVta>` +
      `<CbteTipo>${input.cbteTipo}</CbteTipo>` +
      "</FeCabReq>" +
      "<FeDetReq>" +
      input.detalles.map(buildFecaeDetXml).join("") +
      "</FeDetReq>" +
      "</FeCAEReq>";

    const res = await this.invoke<{
      FeCabResp?: Record<string, unknown>;
      FeDetResp?: { FECAEDetResponse?: Record<string, unknown> | Record<string, unknown>[] };
      Errors?: Record<string, unknown>;
      Events?: Record<string, unknown>;
    }>("FECAESolicitar", innerXml);

    const errores = parseIssues(res.Errors, "Err");
    const eventos = parseIssues(res.Events, "Evt");
    const cab = res.FeCabResp ?? {};

    const detalles: CaeDetalleResult[] = asArray(res.FeDetResp?.FECAEDetResponse).map((d) => ({
      concepto: Number(d.Concepto ?? 0),
      docTipo: Number(d.DocTipo ?? 0),
      docNro: String(d.DocNro ?? "0"),
      cbteDesde: Number(d.CbteDesde ?? 0),
      cbteHasta: Number(d.CbteHasta ?? 0),
      cbteFch: String(d.CbteFch ?? ""),
      resultado: String(d.Resultado ?? "R"),
      cae: String(d.CAE ?? ""),
      caeFchVto: String(d.CAEFchVto ?? ""),
      observaciones: parseIssues(d.Observaciones as Record<string, unknown> | undefined, "Obs"),
    }));

    const observaciones = detalles.flatMap((d) => d.observaciones);
    const result: SolicitarCaeResult = {
      cuit: String(cab.Cuit ?? auth.cuit),
      ptoVta: Number(cab.PtoVta ?? input.ptoVta),
      cbteTipo: Number(cab.CbteTipo ?? input.cbteTipo),
      fchProceso: String(cab.FchProceso ?? ""),
      resultado: String(cab.Resultado ?? "R"),
      reproceso: String(cab.Reproceso ?? "N"),
      detalles,
      observaciones,
      errores,
      eventos,
    };

    const shouldThrow = options?.throwOnRejection ?? true;
    if (shouldThrow && (errores.length > 0 || result.resultado !== "A")) {
      const issues = errores.length > 0 ? errores : observaciones;
      const summary =
        issues.length > 0
          ? issues
              .map((i) => `[${i.code}] ${i.friendlyMessage ?? i.message}`)
              .join("; ")
          : `Resultado=${result.resultado}`;
      throw new ArcaValidationError(`ARCA rechazó el comprobante: ${summary}`, issues);
    }

    return result;
  }

  /**
   * Consulta un comprobante ya emitido (`FECompConsultar`).
   * Devuelve `null` si el comprobante no existe en ARCA (clave para idempotencia).
   */
  async consultarComprobante(
    auth: FeAuth,
    ptoVta: number,
    cbteTipo: CbteTipo | number,
    cbteNro: number,
  ): Promise<ComprobanteConsultado | null> {
    const innerXml =
      authXml(auth) +
      "<FeCompConsReq>" +
      `<CbteTipo>${cbteTipo}</CbteTipo>` +
      `<CbteNro>${cbteNro}</CbteNro>` +
      `<PtoVta>${ptoVta}</PtoVta>` +
      "</FeCompConsReq>";

    const res = await this.invoke<{
      ResultGet?: Record<string, unknown>;
      Errors?: Record<string, unknown>;
    }>("FECompConsultar", innerXml);

    const errors = parseIssues(res.Errors, "Err");
    if (errors.length > 0) {
      // Código 602 = "Sin resultados" (el comprobante todavía no existe)
      if (errors.every((e) => e.code === 602)) {
        return null;
      }
      throw new ArcaValidationError(
        `Error en FECompConsultar: ${errors.map((e) => `[${e.code}] ${e.message}`).join("; ")}`,
        errors,
      );
    }

    const r = res.ResultGet;
    if (!r) return null;

    return {
      ptoVta: Number(r.PtoVta ?? ptoVta),
      cbteTipo: Number(r.CbteTipo ?? cbteTipo),
      cbteDesde: Number(r.CbteDesde ?? cbteNro),
      cbteHasta: Number(r.CbteHasta ?? cbteNro),
      cbteFch: String(r.CbteFch ?? ""),
      concepto: Number(r.Concepto ?? 0),
      docTipo: Number(r.DocTipo ?? 0),
      docNro: String(r.DocNro ?? "0"),
      impTotal: Number(r.ImpTotal ?? 0),
      impNeto: Number(r.ImpNeto ?? 0),
      impIVA: Number(r.ImpIVA ?? 0),
      monId: String(r.MonId ?? "PES"),
      monCotiz: Number(r.MonCotiz ?? 1),
      resultado: String(r.Resultado ?? ""),
      codAutorizacion: String(r.CodAutorizacion ?? ""),
      emisionTipo: String(r.EmisionTipo ?? ""),
      fchVto: String(r.FchVto ?? ""),
      fchProceso: String(r.FchProceso ?? ""),
      observaciones: parseIssues(r.Observaciones as Record<string, unknown> | undefined, "Obs"),
    };
  }

  /**
   * Lista los puntos de venta habilitados para el CUIT.
   */
  async puntosDeVenta(auth: FeAuth): Promise<PuntoVentaInfo[]> {
    const res = await this.invoke<{
      ResultGet?: { PtoVenta?: Record<string, unknown> | Record<string, unknown>[] };
      Errors?: Record<string, unknown>;
    }>("FEParamGetPtosVenta", authXml(auth));

    const errors = parseIssues(res.Errors, "Err");
    if (errors.length > 0) {
      if (errors.every((e) => e.code === 602)) {
        return [];
      }
      throw new ArcaValidationError(
        `Error en FEParamGetPtosVenta: ${errors.map((e) => `[${e.code}] ${e.message}`).join("; ")}`,
        errors,
      );
    }

    return asArray(res.ResultGet?.PtoVenta).map((pv) => ({
      nro: Number(pv.Nro ?? 0),
      emisionTipo: String(pv.EmisionTipo ?? ""),
      bloqueado: String(pv.Bloqueado ?? "N") === "S",
      fchBaja: pv.FchBaja ? String(pv.FchBaja) : undefined,
    }));
  }

  /**
   * Consulta la tabla oficial de condiciones frente al IVA del receptor (RG 5616).
   */
  async condicionesIvaReceptor(
    auth: FeAuth,
    claseCmp?: "A" | "B" | "C" | "M",
  ): Promise<CondicionIvaReceptorInfo[]> {
    const innerXml =
      authXml(auth) + (claseCmp ? `<ClaseCmp>${escapeXml(claseCmp)}</ClaseCmp>` : "");

    const res = await this.invoke<{
      ResultGet?: {
        CondicionIvaReceptor?: Record<string, unknown> | Record<string, unknown>[];
      };
      Errors?: Record<string, unknown>;
    }>("FEParamGetCondicionIvaReceptor", innerXml);

    const errors = parseIssues(res.Errors, "Err");
    if (errors.length > 0) {
      throw new ArcaValidationError(
        `Error en FEParamGetCondicionIvaReceptor: ${errors.map((e) => `[${e.code}] ${e.message}`).join("; ")}`,
        errors,
      );
    }

    return asArray(res.ResultGet?.CondicionIvaReceptor).map((c) => ({
      id: Number(c.Id ?? 0),
      desc: String(c.Desc ?? ""),
      cmpClase: String(c.Cmp_Clase ?? ""),
    }));
  }

  /**
   * Consulta la cotización oficial de una moneda (ej. `"DOL"`).
   */
  async cotizacion(
    auth: FeAuth,
    monId: MonedaId,
    fchCotiz?: string,
  ): Promise<CotizacionInfo> {
    const innerXml =
      authXml(auth) +
      `<MonId>${escapeXml(monId)}</MonId>` +
      (fchCotiz ? `<FchCotiz>${escapeXml(fchCotiz)}</FchCotiz>` : "");

    const res = await this.invoke<{
      ResultGet?: { MonId?: string; MonCotiz?: string; FchCotiz?: string };
      Errors?: Record<string, unknown>;
    }>("FEParamGetCotizacion", innerXml);

    const errors = parseIssues(res.Errors, "Err");
    if (errors.length > 0) {
      throw new ArcaValidationError(
        `Error en FEParamGetCotizacion: ${errors.map((e) => `[${e.code}] ${e.message}`).join("; ")}`,
        errors,
      );
    }

    const r = res.ResultGet;
    if (!r) {
      throw new ArcaError(`ARCA no devolvió cotización para ${monId}`);
    }

    return {
      monId: String(r.MonId ?? monId),
      monCotiz: Number(r.MonCotiz ?? 0),
      fchCotiz: String(r.FchCotiz ?? ""),
    };
  }
}
