import type {
  CbteTipo,
  Concepto,
  CondicionIvaReceptorId,
  DocTipo,
  MonedaId,
  PersonaPadron,
} from "@facturai/arca";
import type {
  ClaseDocumento,
  ComprobanteAsociado,
  CondicionIvaEmisor,
  ItemComprobante,
  LetraComprobante,
  TributoComprobante,
} from "@facturai/invoicing";

export interface EmisorProfile {
  cuit: string;
  razonSocial: string;
  condicionIva: CondicionIvaEmisor;
  condicionIvaLabel: string;
  ptoVta: number;
  categoriaMonotributo?: string;
  /** Tope anual de facturación de la categoría actual (en ARS) para alertas proactivas */
  topeAnualMonotributo?: number;
  domicilio?: string;
  ingresosBrutos?: string;
  inicioActividades?: string;
  whatsappPhone?: string;
}

export interface ClienteRecord {
  id: string;
  nombre: string;
  docTipo: DocTipo;
  docNro: string;
  condicionIvaId: CondicionIvaReceptorId;
  email?: string;
  domicilio?: string;
  notas?: string;
}

export type EstadoComprobante = "borrador" | "emitido" | "cancelado" | "rechazado";

export interface AuditEntry {
  at: string;
  actor: "agente" | "usuario" | "sistema";
  action: string;
  detail?: string;
}

export interface ComprobanteRecord {
  id: string;
  estado: EstadoComprobante;
  clase: ClaseDocumento;
  letra: LetraComprobante;
  cbteTipo: CbteTipo;
  ptoVta: number;
  cbteNro?: number;
  concepto: Concepto;
  fechaEmision: string;
  fechaServicioDesde?: string;
  fechaServicioHasta?: string;
  fechaVtoPago?: string;
  moneda: MonedaId;
  cotizacion: number;
  preciosIncluyenIva: boolean;
  condicionVenta?: string;
  receptor: {
    clienteId?: string;
    nombre: string;
    docTipo: DocTipo;
    docNro: string;
    condicionIvaId: CondicionIvaReceptorId;
    email?: string;
    domicilio?: string;
  };
  items: ItemComprobante[];
  impNeto: number;
  impTotConc?: number;
  impOpEx?: number;
  impIVA: number;
  impTrib?: number;
  impTotal: number;
  tributos?: TributoComprobante[];
  comprobantesAsociados?: ComprobanteAsociado[];
  cae?: string;
  caeFchVto?: string;
  qrUrl?: string;
  motivo?: string;
  createdAt: string;
  confirmedAt?: string;
  auditLog: AuditEntry[];
}

export interface ResumenFacturacion {
  periodo: string;
  cantidadEmitidos: number;
  cantidadNotasCredito: number;
  totalFacturadoBruto: number;
  totalNotasCredito: number;
  totalNetoPeriodo: number;
  acumuladoUltimos12Meses: number;
  categoriaMonotributo?: string;
  topeAnualMonotributo?: number;
  porcentajeTopeMonotributo?: number;
}

export interface AgentStore {
  getEmisor(): Promise<EmisorProfile>;
  buscarClientes(query: string): Promise<ClienteRecord[]>;
  guardarCliente(input: Omit<ClienteRecord, "id"> & { id?: string }): Promise<ClienteRecord>;
  consultarCuitPadron(cuit: string): Promise<PersonaPadron>;
  crearBorrador(
    draft: Omit<ComprobanteRecord, "id" | "createdAt" | "auditLog">,
  ): Promise<ComprobanteRecord>;
  listarComprobantes(filtros?: {
    estado?: EstadoComprobante;
    limite?: number;
  }): Promise<ComprobanteRecord[]>;
  buscarComprobantePorNumero(nro: number, ptoVta?: number): Promise<ComprobanteRecord | null>;
  obtenerComprobante(id: string): Promise<ComprobanteRecord | null>;
  resumenFacturacion(periodo: "mes_actual" | "mes_anterior" | "trimestre" | "anio"): Promise<ResumenFacturacion>;
}

export interface AgentMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ToolEvent {
  tool: string;
  summary: string;
  ok: boolean;
}

export interface AgentTurnResult {
  reply: string;
  draftCreated?: ComprobanteRecord;
  toolEvents: ToolEvent[];
  mode: "llm" | "demo-local";
  provider?: string;
}
