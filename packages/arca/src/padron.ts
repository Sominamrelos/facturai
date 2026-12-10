import {
  ARCA_ENDPOINTS,
  CONDICION_IVA_RECEPTOR,
  type ArcaEnvironment,
  type CondicionIvaReceptorId,
} from "./constants";
import { assertValidCuit } from "./cuit";
import { ArcaError } from "./errors";
import {
  asArray,
  callSoap,
  defaultSoapTransport,
  escapeXml,
  type SoapTransport,
} from "./soap";
import type { DummyStatus, FeAuth } from "./wsfev1";

const PADRON_A5_NS = "http://a5.soap.ws.server.puc.sr/";

export interface DomicilioFiscal {
  direccion?: string;
  localidad?: string;
  provincia?: string;
  codigoPostal?: string;
}

export interface PersonaPadron {
  cuit: string;
  tipoPersona: "FISICA" | "JURIDICA" | string;
  nombreCompleto: string;
  razonSocial?: string;
  nombre?: string;
  apellido?: string;
  estadoClave: string;
  domicilioFiscal?: DomicilioFiscal;
  esMonotributista: boolean;
  categoriaMonotributo?: string;
  esResponsableInscripto: boolean;
  esExentoIva: boolean;
  /** Condición IVA sugerida para CondicionIVAReceptorId (RG 5616) */
  condicionIvaReceptorId: CondicionIvaReceptorId;
  impuestosActivos: Array<{ id: number; descripcion: string }>;
  errores: string[];
}

export interface PadronA5ClientOptions {
  env: ArcaEnvironment;
  transport?: SoapTransport;
  endpoint?: string;
  timeoutMs?: number;
}

/**
 * Infere la condición frente al IVA a partir de los impuestos activos devueltos por Padrón A5.
 * IDs estándar de impuestos en ARCA:
 * - 20: Monotributo
 * - 30: IVA (Responsable Inscripto)
 * - 32: IVA Exento
 * - 33: IVA Responsable No Inscripto
 * - 34: IVA No Alcanzado
 * - 5095: Monotributo Social
 */
export function inferCondicionIvaFromPadron(params: {
  hasMonotributo: boolean;
  impuestoIds: number[];
}): {
  esMonotributista: boolean;
  esResponsableInscripto: boolean;
  esExentoIva: boolean;
  condicionIvaReceptorId: CondicionIvaReceptorId;
} {
  const ids = new Set(params.impuestoIds);
  const esResponsableInscripto = ids.has(30);
  const esExentoIva = ids.has(32);
  const esMonotributoSocial = ids.has(5095);
  const esMonotributista = params.hasMonotributo || ids.has(20) || esMonotributoSocial;

  let condicionIvaReceptorId: CondicionIvaReceptorId = CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL;
  if (esResponsableInscripto) {
    condicionIvaReceptorId = CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO;
  } else if (esMonotributoSocial) {
    condicionIvaReceptorId = CONDICION_IVA_RECEPTOR.MONOTRIBUTISTA_SOCIAL;
  } else if (esMonotributista) {
    condicionIvaReceptorId = CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO;
  } else if (esExentoIva) {
    condicionIvaReceptorId = CONDICION_IVA_RECEPTOR.IVA_SUJETO_EXENTO;
  } else if (ids.has(34)) {
    condicionIvaReceptorId = CONDICION_IVA_RECEPTOR.IVA_NO_ALCANZADO;
  }

  return {
    esMonotributista,
    esResponsableInscripto,
    esExentoIva,
    condicionIvaReceptorId,
  };
}

export class PadronA5Client {
  private readonly endpoint: string;
  private readonly transport: SoapTransport;
  private readonly timeoutMs?: number;

  constructor(options: PadronA5ClientOptions) {
    this.endpoint = options.endpoint ?? ARCA_ENDPOINTS[options.env].padronA5;
    this.transport = options.transport ?? defaultSoapTransport;
    this.timeoutMs = options.timeoutMs;
  }

  async dummy(): Promise<DummyStatus> {
    const body = await callSoap<{
      dummyResponse?: {
        return?: { appserver?: string; dbserver?: string; authserver?: string };
      };
    }>(
      {
        url: this.endpoint,
        soapAction: "",
        bodyXml: `<a5:dummy xmlns:a5="${PADRON_A5_NS}"/>`,
        timeoutMs: this.timeoutMs,
      },
      this.transport,
    );

    const r = body.dummyResponse?.return;
    return {
      appServer: String(r?.appserver ?? "UNKNOWN"),
      dbServer: String(r?.dbserver ?? "UNKNOWN"),
      authServer: String(r?.authserver ?? "UNKNOWN"),
    };
  }

  /**
   * Consulta datos fiscales en Constancia de Inscripción (`getPersona_v2`).
   * Requiere ticket WSAA para el servicio `ws_sr_constancia_inscripcion`.
   */
  async consultarPersona(auth: FeAuth, cuitAConsultar: string | number): Promise<PersonaPadron> {
    const cuitRepresentada = assertValidCuit(auth.cuit);
    const idPersona = assertValidCuit(cuitAConsultar);

    const bodyXml =
      `<a5:getPersona_v2 xmlns:a5="${PADRON_A5_NS}">` +
      `<token>${escapeXml(auth.token)}</token>` +
      `<sign>${escapeXml(auth.sign)}</sign>` +
      `<cuitRepresentada>${cuitRepresentada}</cuitRepresentada>` +
      `<idPersona>${idPersona}</idPersona>` +
      "</a5:getPersona_v2>";

    const body = await callSoap<{
      getPersona_v2Response?: { personaReturn?: Record<string, unknown> };
    }>(
      {
        url: this.endpoint,
        soapAction: "",
        bodyXml,
        timeoutMs: this.timeoutMs,
      },
      this.transport,
    );

    const pr = body.getPersona_v2Response?.personaReturn;
    if (!pr) {
      throw new ArcaError("Padrón A5 no devolvió personaReturn");
    }

    const dg = pr.datosGenerales as Record<string, unknown> | undefined;
    const dm = pr.datosMonotributo as Record<string, unknown> | undefined;
    const drg = pr.datosRegimenGeneral as Record<string, unknown> | undefined;

    const errores: string[] = [];
    for (const errKey of ["errorConstancia", "errorMonotributo", "errorRegimenGeneral"]) {
      const errBlock = pr[errKey] as Record<string, unknown> | undefined;
      if (errBlock) {
        if (errBlock.mensaje) errores.push(String(errBlock.mensaje));
        for (const e of asArray(errBlock.error as string | string[] | undefined)) {
          errores.push(String(e));
        }
      }
    }

    if (!dg) {
      throw new ArcaError(
        `No se encontraron datos para el CUIT ${idPersona}${errores.length ? `: ${errores.join("; ")}` : ""}`,
      );
    }

    const rawImpuestos = [
      ...asArray(dm?.impuesto as Record<string, unknown> | Record<string, unknown>[] | undefined),
      ...asArray(drg?.impuesto as Record<string, unknown> | Record<string, unknown>[] | undefined),
    ];

    const impuestosActivos = rawImpuestos
      .filter((imp) => {
        const estado = String(imp.estadoImpuesto ?? "ACTIVO").toUpperCase();
        return estado === "ACTIVO" || estado === "AC";
      })
      .map((imp) => ({
        id: Number(imp.idImpuesto ?? 0),
        descripcion: String(imp.descripcionImpuesto ?? ""),
      }));

    const catMono = dm?.categoriaMonotributo as Record<string, unknown> | undefined;
    const condicion = inferCondicionIvaFromPadron({
      hasMonotributo: Boolean(dm && catMono),
      impuestoIds: impuestosActivos.map((i) => i.id),
    });

    const razonSocial = dg.razonSocial ? String(dg.razonSocial) : undefined;
    const nombre = dg.nombre ? String(dg.nombre) : undefined;
    const apellido = dg.apellido ? String(dg.apellido) : undefined;
    const nombreCompleto =
      razonSocial ?? ([apellido, nombre].filter(Boolean).join(", ") || idPersona);

    const dom = dg.domicilioFiscal as Record<string, unknown> | undefined;
    const domicilioFiscal: DomicilioFiscal | undefined = dom
      ? {
          direccion: dom.direccion ? String(dom.direccion) : undefined,
          localidad: dom.localidad ? String(dom.localidad) : undefined,
          provincia: dom.descripcionProvincia ? String(dom.descripcionProvincia) : undefined,
          codigoPostal: dom.codPostal ? String(dom.codPostal) : undefined,
        }
      : undefined;

    return {
      cuit: String(dg.idPersona ?? idPersona),
      tipoPersona: String(dg.tipoPersona ?? ""),
      nombreCompleto,
      razonSocial,
      nombre,
      apellido,
      estadoClave: String(dg.estadoClave ?? ""),
      domicilioFiscal,
      esMonotributista: condicion.esMonotributista,
      categoriaMonotributo: catMono?.descripcionCategoria
        ? String(catMono.descripcionCategoria)
        : undefined,
      esResponsableInscripto: condicion.esResponsableInscripto,
      esExentoIva: condicion.esExentoIva,
      condicionIvaReceptorId: condicion.condicionIvaReceptorId,
      impuestosActivos,
      errores,
    };
  }
}
