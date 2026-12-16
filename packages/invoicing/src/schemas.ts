import {
  ALICUOTA_IVA,
  CONCEPTO,
  CONDICION_IVA_RECEPTOR,
  DOC_TIPO,
  MONEDA,
  isValidCuit,
} from "@facturai/arca";
import { z } from "zod";

export const CondicionIvaEmisorSchema = z.enum([
  "monotributo",
  "responsable_inscripto",
  "responsable_inscripto_m",
  "exento",
]);

export type CondicionIvaEmisor = z.infer<typeof CondicionIvaEmisorSchema>;

export const ClaseDocumentoSchema = z.enum(["factura", "nota_credito", "nota_debito"]);
export type ClaseDocumento = z.infer<typeof ClaseDocumentoSchema>;

const yyyymmddRegex = /^\d{8}$/;

export const FechaArcaSchema = z
  .string()
  .regex(yyyymmddRegex, "La fecha debe tener formato YYYYMMDD");

export const EmisorFiscalSchema = z.object({
  cuit: z.string().refine(isValidCuit, "CUIT del emisor inválido"),
  condicionIva: CondicionIvaEmisorSchema,
  ptoVta: z.number().int().min(1).max(99999),
});

export type EmisorFiscal = z.infer<typeof EmisorFiscalSchema>;

export const ReceptorComprobanteSchema = z.object({
  nombre: z.string().min(1, "El nombre del receptor es obligatorio"),
  docTipo: z.nativeEnum(DOC_TIPO),
  docNro: z.string().default("0"),
  condicionIvaId: z.nativeEnum(CONDICION_IVA_RECEPTOR),
  email: z.string().email().optional(),
});

export type ReceptorComprobante = z.infer<typeof ReceptorComprobanteSchema>;

export const ItemComprobanteSchema = z.object({
  descripcion: z.string().min(1, "La descripción del ítem es obligatoria"),
  cantidad: z.number().positive("La cantidad debe ser mayor a cero"),
  unidadMedida: z.string().min(1).optional(),
  precioUnitario: z.number().positive("El precio unitario debe ser mayor a cero"),
  /** Bonificación / descuento porcentual sobre el ítem (0 a 100). */
  bonificacionPct: z.number().min(0).max(100).optional(),
  /** Alícuota de IVA (usada en comprobantes A y B; en C se ignora porque no discrimina IVA). Default 21%. */
  alicuotaIvaId: z.nativeEnum(ALICUOTA_IVA).default(ALICUOTA_IVA.VEINTIUNO),
});

export type ItemComprobante = z.infer<typeof ItemComprobanteSchema>;

export const TributoComprobanteSchema = z.object({
  /** ID oficial ARCA (FEParamGetTiposTributos): 1=Nacional, 2=Provincial/IIBB, 3=Municipal, 4=Interno, 6=Percep. IVA, 7=Percep. IIBB, 99=Otros */
  id: z.number().int().positive().default(7),
  desc: z.string().min(1, "La descripción del tributo es obligatoria"),
  baseImp: z.number().min(0),
  alic: z.number().min(0).max(100),
  importe: z.number().min(0).optional(),
});

export type TributoComprobante = z.infer<typeof TributoComprobanteSchema>;

export const ComprobanteAsociadoSchema = z.object({
  tipo: z.number().int().positive(),
  ptoVta: z.number().int().min(1).max(99999),
  nro: z.number().int().positive(),
  cuit: z.string().refine(isValidCuit, "CUIT del comprobante asociado inválido").optional(),
  cbteFch: FechaArcaSchema.optional(),
});

export type ComprobanteAsociado = z.infer<typeof ComprobanteAsociadoSchema>;

export const BorradorComprobanteSchema = z.object({
  emisor: EmisorFiscalSchema,
  receptor: ReceptorComprobanteSchema,
  clase: ClaseDocumentoSchema.default("factura"),
  concepto: z.nativeEnum(CONCEPTO),
  fechaEmision: FechaArcaSchema,
  fechaServicioDesde: FechaArcaSchema.optional(),
  fechaServicioHasta: FechaArcaSchema.optional(),
  fechaVtoPago: FechaArcaSchema.optional(),
  moneda: z.string().default(MONEDA.PESOS),
  cotizacion: z.number().positive().default(1),
  /** Si el precio unitario de los ítems ya incluye IVA (típico en Factura B o frases "100.000 final"). */
  preciosIncluyenIva: z.boolean().default(true),
  items: z.array(ItemComprobanteSchema).min(1, "Debe incluir al menos un ítem"),
  tributos: z.array(TributoComprobanteSchema).optional(),
  comprobantesAsociados: z.array(ComprobanteAsociadoSchema).optional(),
});

export type BorradorComprobante = z.infer<typeof BorradorComprobanteSchema>;
export type BorradorComprobanteInput = z.input<typeof BorradorComprobanteSchema>;
