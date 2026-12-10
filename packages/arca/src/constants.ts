export type ArcaEnvironment = "homologacion" | "produccion";

export type ArcaServiceName = "wsfe" | "ws_sr_constancia_inscripcion";

export interface ArcaEndpoints {
  wsaa: string;
  wsfev1: string;
  padronA5: string;
}

/**
 * Endpoints oficiales verificados contra los WSDL de ARCA (ex-AFIP).
 * Nota: los hostnames siguen bajo `afip.gob.ar`.
 */
export const ARCA_ENDPOINTS: Record<ArcaEnvironment, ArcaEndpoints> = {
  homologacion: {
    wsaa: "https://wsaahomo.afip.gov.ar/ws/services/LoginCms",
    wsfev1: "https://wswhomo.afip.gov.ar/wsfev1/service.asmx",
    padronA5: "https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5",
  },
  produccion: {
    wsaa: "https://wsaa.afip.gov.ar/ws/services/LoginCms",
    wsfev1: "https://servicios1.afip.gov.ar/wsfev1/service.asmx",
    padronA5: "https://aws.afip.gov.ar/sr-padron/webservices/personaServiceA5",
  },
};

export const ARCA_QR_BASE_URL = "https://www.afip.gob.ar/fe/qr/";

export const CBTE_TIPO = {
  FACTURA_A: 1,
  NOTA_DEBITO_A: 2,
  NOTA_CREDITO_A: 3,
  RECIBO_A: 4,
  FACTURA_B: 6,
  NOTA_DEBITO_B: 7,
  NOTA_CREDITO_B: 8,
  RECIBO_B: 9,
  FACTURA_C: 11,
  NOTA_DEBITO_C: 12,
  NOTA_CREDITO_C: 13,
  RECIBO_C: 15,
  FACTURA_M: 51,
  NOTA_DEBITO_M: 52,
  NOTA_CREDITO_M: 53,
} as const;

export type CbteTipo = (typeof CBTE_TIPO)[keyof typeof CBTE_TIPO];

export const CONCEPTO = {
  PRODUCTOS: 1,
  SERVICIOS: 2,
  PRODUCTOS_Y_SERVICIOS: 3,
} as const;

export type Concepto = (typeof CONCEPTO)[keyof typeof CONCEPTO];

export const DOC_TIPO = {
  CUIT: 80,
  CUIL: 86,
  CDI: 87,
  LE: 89,
  LC: 90,
  CI_EXTRANJERA: 91,
  PASAPORTE: 94,
  DNI: 96,
  SIN_IDENTIFICAR: 99,
} as const;

export type DocTipo = (typeof DOC_TIPO)[keyof typeof DOC_TIPO];

/**
 * Códigos de CondicionIVAReceptorId (obligatorio en WSFEv1 por RG 5616).
 * Lista completa disponible en tiempo real vía `FEParamGetCondicionIvaReceptor`.
 */
export const CONDICION_IVA_RECEPTOR = {
  IVA_RESPONSABLE_INSCRIPTO: 1,
  IVA_SUJETO_EXENTO: 4,
  CONSUMIDOR_FINAL: 5,
  RESPONSABLE_MONOTRIBUTO: 6,
  SUJETO_NO_CATEGORIZADO: 7,
  PROVEEDOR_DEL_EXTERIOR: 8,
  CLIENTE_DEL_EXTERIOR: 9,
  IVA_LIBERADO_LEY_19640: 10,
  MONOTRIBUTISTA_SOCIAL: 13,
  IVA_NO_ALCANZADO: 15,
  MONOTRIBUTO_TRABAJADOR_INDEPENDIENTE_PROMOVIDO: 16,
} as const;

export type CondicionIvaReceptorId =
  (typeof CONDICION_IVA_RECEPTOR)[keyof typeof CONDICION_IVA_RECEPTOR];

export const ALICUOTA_IVA = {
  NO_GRAVADO: 1,
  EXENTO: 2,
  CERO: 3,
  DIEZ_COMA_CINCO: 4,
  VEINTIUNO: 5,
  VEINTISIETE: 6,
  CINCO: 8,
  DOS_COMA_CINCO: 9,
} as const;

export type AlicuotaIvaId = (typeof ALICUOTA_IVA)[keyof typeof ALICUOTA_IVA];

export const MONEDA = {
  PESOS: "PES",
  DOLARES: "DOL",
  EUROS: "060",
} as const;

export type MonedaId = (typeof MONEDA)[keyof typeof MONEDA] | (string & {});

/**
 * Mensajes amigables para los códigos de error/observación más frecuentes de WSFEv1.
 */
export const ARCA_ERROR_EXPLANATIONS: Record<number, string> = {
  600: "El token de autenticación venció o es inválido. Hay que renovar el ticket en WSAA.",
  601: "El CUIT informado no tiene autorizado este servicio. Verificá la delegación en el Administrador de Relaciones de ARCA.",
  10001: "El punto de venta informado no está habilitado para Web Services.",
  10013: "Para Factura A el cliente debe tener CUIT válido y condición compatible.",
  10015: "El documento del receptor no es válido o falta identificar al consumidor final por superar el tope.",
  10016: "El número de comprobante no coincide con el siguiente al último autorizado.",
  10048: "El importe total no coincide con la suma de neto, IVA, exento, no gravado y tributos.",
  10242: "El código de condición frente al IVA del receptor no es un valor permitido (RG 5616).",
  10243: "La condición frente al IVA del receptor no es compatible con la letra del comprobante (RG 5616).",
  10246: "Falta informar la condición frente al IVA del receptor (obligatoria por RG 5616).",
};
