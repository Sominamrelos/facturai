import type {
  AgentStore,
  AuditEntry,
  ClienteRecord,
  ComprobanteRecord,
  EmisorProfile,
  EstadoComprobante,
  ResumenFacturacion,
} from "@facturai/agent";
import {
  CONDICION_IVA_RECEPTOR,
  normalizeCuit,
  type AlicuotaIvaId,
  type ArcaClient,
  type CbteTipo,
  type ComprobanteConsultado,
  type Concepto,
  type CondicionIvaReceptorId,
  type DocTipo,
  type PersonaPadron,
} from "@facturai/arca";
import {
  emitirConIdempotencia,
  InMemoryLockProvider,
  type ClaseDocumento,
  type CondicionIvaEmisor,
  type EmisionResultado,
  type EmissionRecord,
  type EmissionStateStore,
  type LetraComprobante,
  type LockProvider,
} from "@facturai/invoicing";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { FacturaiDb } from "./connection";
import { dispatchOutgoingWebhook } from "./integrations";
import {
  auditLogs,
  clientes,
  comprobanteItems,
  comprobantes,
  emisores,
  sandboxSecuencias,
} from "./schema";

function addDaysYyyymmdd(yyyymmdd: string, days: number): string {
  const y = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6)) - 1;
  const d = Number(yyyymmdd.slice(6, 8));
  const dt = new Date(Date.UTC(y, m, d + days));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())}`;
}

const sharedLockProvider = new InMemoryLockProvider();

/**
 * Implementación persistente en PostgreSQL de `EmissionStateStore`.
 * Guarda `cbte_nro_asignado` en la fila del comprobante ANTES de llamar a `FECAESolicitar`,
 * permitiendo recuperar el comprobante vía `FECompConsultar` incluso tras un reinicio del servidor.
 */
export class PgEmissionStateStore implements EmissionStateStore {
  constructor(
    private readonly db: FacturaiDb,
    private readonly emisorId: string,
  ) {}

  async get(idempotencyKey: string): Promise<EmissionRecord | null> {
    const [row] = await this.db
      .select({ cbteNroAsignado: comprobantes.cbteNroAsignado })
      .from(comprobantes)
      .where(and(eq(comprobantes.id, idempotencyKey), eq(comprobantes.emisorId, this.emisorId)))
      .limit(1);

    if (!row || row.cbteNroAsignado === null) return null;
    return { cbteNroAsignado: row.cbteNroAsignado };
  }

  async save(idempotencyKey: string, record: EmissionRecord): Promise<void> {
    await this.db
      .update(comprobantes)
      .set({ cbteNroAsignado: record.cbteNroAsignado ?? null })
      .where(and(eq(comprobantes.id, idempotencyKey), eq(comprobantes.emisorId, this.emisorId)));
  }
}

export interface TenantRepositoryOptions {
  db: FacturaiDb;
  emisorId: string;
  /** Cliente real de ARCA (si está configurado con certificado en homologación o producción) */
  arcaClient?: ArcaClient | null;
  lockProvider?: LockProvider;
  /** Fetch inyectable para tests de webhooks salientes (n8n) */
  webhookFetch?: typeof fetch;
}

/**
 * Repositorio multi-tenant en PostgreSQL/Drizzle estrictamente acotado a un `emisorId`.
 * Implementa `AgentStore` para que el agente conversacional opere directo contra Postgres.
 */
/**
 * Normaliza números argentinos de WhatsApp a formato E.164 sin "+" (ej. `5491155550101`).
 * Meta Cloud API suele enviar `549<codArea><numero>` para celulares argentinos, mientras los
 * usuarios a veces escriben `+54 11 ...`, `011 ...` o `11 ...`.
 */
export function normalizeWhatsAppPhone(raw: string): string {
  let digits = raw.replace(/[^0-9]/g, "");
  if (!digits) return "";
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0")) digits = digits.slice(1);

  // Si ya viene con 54 pero sin el 9 móvil y tiene 12 dígitos (54 + 10 dígitos), agregamos 9
  if (digits.startsWith("54") && !digits.startsWith("549") && digits.length === 12) {
    return `549${digits.slice(2)}`;
  }
  // Si viene solo código de área + número argentino (10 dígitos, ej. 1155550101)
  if (digits.length === 10) {
    return `549${digits}`;
  }
  return digits;
}

export async function findEmisorIdByWhatsAppPhone(
  db: FacturaiDb,
  rawPhone: string,
): Promise<string | null> {
  const normalized = normalizeWhatsAppPhone(rawPhone);
  if (!normalized) return null;

  const candidates = [normalized];
  if (normalized.startsWith("549")) {
    candidates.push(`54${normalized.slice(3)}`);
  }

  const [row] = await db
    .select({ id: emisores.id })
    .from(emisores)
    .where(inArray(emisores.whatsappPhone, candidates))
    .limit(1);

  return row?.id ?? null;
}

export class TenantFacturaiRepository implements AgentStore {
  private readonly db: FacturaiDb;
  readonly emisorId: string;
  private readonly arcaClient: ArcaClient | null;
  private readonly lockProvider: LockProvider;
  private readonly stateStore: PgEmissionStateStore;
  private readonly webhookFetch?: typeof fetch;

  constructor(options: TenantRepositoryOptions) {
    this.db = options.db;
    this.emisorId = options.emisorId;
    this.arcaClient = options.arcaClient ?? null;
    this.lockProvider = options.lockProvider ?? sharedLockProvider;
    this.stateStore = new PgEmissionStateStore(this.db, this.emisorId);
    this.webhookFetch = options.webhookFetch;
  }

  async getEmisor(): Promise<EmisorProfile> {
    const [row] = await this.db
      .select()
      .from(emisores)
      .where(eq(emisores.id, this.emisorId))
      .limit(1);

    if (!row) {
      throw new Error("Perfil emisor no encontrado.");
    }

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

  async setWhatsAppPhone(rawPhone: string | null): Promise<string | null> {
    const normalized = rawPhone ? normalizeWhatsAppPhone(rawPhone) : null;
    if (rawPhone && (!normalized || normalized.length < 10)) {
      throw new Error("Ingresá un número de WhatsApp válido (ej. +54 9 11 5555-0101).");
    }

    await this.db
      .update(emisores)
      .set({ whatsappPhone: normalized })
      .where(eq(emisores.id, this.emisorId));

    return normalized;
  }

  async buscarClientes(query: string): Promise<ClienteRecord[]> {
    const rows = await this.db
      .select()
      .from(clientes)
      .where(eq(clientes.emisorId, this.emisorId))
      .orderBy(desc(clientes.createdAt));

    const mapped = rows.map(this.mapCliente);
    const norm = (s: string) =>
      s
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim();

    const q = norm(query);
    if (!q) return mapped;

    const qDigits = q.replace(/[^0-9]/g, "");
    return mapped.filter(
      (c) =>
        norm(c.nombre).includes(q) ||
        (c.email ? norm(c.email).includes(q) : false) ||
        (qDigits.length >= 4 && c.docNro.includes(qDigits)),
    );
  }

  async guardarCliente(input: Omit<ClienteRecord, "id"> & { id?: string }): Promise<ClienteRecord> {
    const docNro = normalizeCuit(input.docNro) || "0";

    if (input.id) {
      const [updated] = await this.db
        .update(clientes)
        .set({
          nombre: input.nombre.trim(),
          docTipo: input.docTipo,
          docNro,
          condicionIvaId: input.condicionIvaId,
          email: input.email ?? null,
          domicilio: input.domicilio ?? null,
          notas: input.notas ?? null,
        })
        .where(and(eq(clientes.id, input.id), eq(clientes.emisorId, this.emisorId)))
        .returning();

      if (!updated) {
        throw new Error("Cliente no encontrado en tu agenda.");
      }
      return this.mapCliente(updated);
    }

    const [created] = await this.db
      .insert(clientes)
      .values({
        emisorId: this.emisorId,
        nombre: input.nombre.trim(),
        docTipo: input.docTipo,
        docNro,
        condicionIvaId: input.condicionIvaId,
        email: input.email ?? null,
        domicilio: input.domicilio ?? null,
        notas: input.notas ?? null,
      })
      .returning();

    if (!created) {
      throw new Error("No se pudo guardar el cliente.");
    }
    return this.mapCliente(created);
  }

  async consultarCuitPadron(cuit: string): Promise<PersonaPadron> {
    const clean = normalizeCuit(cuit);
    if (this.arcaClient) {
      return this.arcaClient.consultarPersona(clean);
    }

    // Busca primero en la agenda del propio emisor
    const [existing] = await this.db
      .select()
      .from(clientes)
      .where(and(eq(clientes.emisorId, this.emisorId), eq(clientes.docNro, clean)))
      .limit(1);

    if (existing) {
      const condId = existing.condicionIvaId as CondicionIvaReceptorId;
      return {
        cuit: clean,
        tipoPersona: clean.startsWith("30") || clean.startsWith("33") ? "JURIDICA" : "FISICA",
        nombreCompleto: existing.nombre,
        estadoClave: "ACTIVO",
        domicilioFiscal: existing.domicilio ? { direccion: existing.domicilio } : undefined,
        esMonotributista: condId === CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO,
        esResponsableInscripto: condId === CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
        esExentoIva: condId === CONDICION_IVA_RECEPTOR.IVA_SUJETO_EXENTO,
        condicionIvaReceptorId: condId,
        impuestosActivos: [],
        errores: [],
      };
    }

    const isJuridica = clean.startsWith("30") || clean.startsWith("33") || clean.startsWith("34");
    return {
      cuit: clean,
      tipoPersona: isJuridica ? "JURIDICA" : "FISICA",
      nombreCompleto: isJuridica
        ? `EMPRESA DEMO ${clean.slice(-4)} S.A.`
        : `CONTRIBUYENTE ${clean.slice(-4)}`,
      estadoClave: "ACTIVO",
      domicilioFiscal: {
        direccion: "Av. Corrientes 1500",
        localidad: "CABA",
        provincia: "CIUDAD AUTÓNOMA DE BUENOS AIRES",
        codigoPostal: "1042",
      },
      esMonotributista: !isJuridica,
      categoriaMonotributo: !isJuridica ? "CATEGORÍA C" : undefined,
      esResponsableInscripto: isJuridica,
      esExentoIva: false,
      condicionIvaReceptorId: isJuridica
        ? CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO
        : CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO,
      impuestosActivos: isJuridica
        ? [{ id: 30, descripcion: "IVA" }]
        : [{ id: 20, descripcion: "MONOTRIBUTO" }],
      errores: [],
    };
  }

  async crearBorrador(
    draft: Omit<ComprobanteRecord, "id" | "createdAt" | "auditLog">,
  ): Promise<ComprobanteRecord> {
    const [created] = await this.db
      .insert(comprobantes)
      .values({
        emisorId: this.emisorId,
        clienteId: draft.receptor.clienteId ?? null,
        estado: draft.estado,
        clase: draft.clase,
        letra: draft.letra,
        cbteTipo: draft.cbteTipo,
        ptoVta: draft.ptoVta,
        cbteNro: draft.cbteNro ?? null,
        concepto: draft.concepto,
        fechaEmision: draft.fechaEmision,
        fechaServicioDesde: draft.fechaServicioDesde ?? null,
        fechaServicioHasta: draft.fechaServicioHasta ?? null,
        fechaVtoPago: draft.fechaVtoPago ?? null,
        moneda: draft.moneda,
        cotizacion: draft.cotizacion,
        preciosIncluyenIva: draft.preciosIncluyenIva,
        condicionVenta: draft.condicionVenta ?? "Contado",
        receptorNombre: draft.receptor.nombre,
        receptorDocTipo: draft.receptor.docTipo,
        receptorDocNro: draft.receptor.docNro,
        receptorCondicionIvaId: draft.receptor.condicionIvaId,
        receptorEmail: draft.receptor.email ?? null,
        receptorDomicilio: draft.receptor.domicilio ?? null,
        impNeto: draft.impNeto,
        impTotConc: draft.impTotConc ?? 0,
        impOpEx: draft.impOpEx ?? 0,
        impIVA: draft.impIVA,
        impTrib: draft.impTrib ?? 0,
        impTotal: draft.impTotal,
        tributos: draft.tributos ?? null,
        comprobantesAsociados: draft.comprobantesAsociados ?? null,
        cae: draft.cae ?? null,
        caeFchVto: draft.caeFchVto ?? null,
        qrUrl: draft.qrUrl ?? null,
        motivo: draft.motivo ?? null,
      })
      .returning();

    if (!created) {
      throw new Error("No se pudo crear el borrador en PostgreSQL.");
    }

    if (draft.items.length > 0) {
      await this.db.insert(comprobanteItems).values(
        draft.items.map((it, idx) => ({
          comprobanteId: created.id,
          orden: idx,
          descripcion: it.descripcion,
          cantidad: it.cantidad,
          unidadMedida: it.unidadMedida ?? "unidades",
          precioUnitario: it.precioUnitario,
          bonificacionPct: it.bonificacionPct ?? 0,
          alicuotaIvaId: it.alicuotaIvaId,
        })),
      );
    }

    await this.db.insert(auditLogs).values({
      emisorId: this.emisorId,
      comprobanteId: created.id,
      actor: "agente",
      action: "borrador_creado",
      detail: `${draft.clase} ${draft.letra} por $${draft.impTotal}`,
    });

    const full = await this.obtenerComprobante(created.id);
    if (!full) throw new Error("Error cargando borrador recién creado.");
    return full;
  }

  async listarComprobantes(filtros?: {
    estado?: EstadoComprobante;
    limite?: number;
  }): Promise<ComprobanteRecord[]> {
    const conditions = [eq(comprobantes.emisorId, this.emisorId)];
    if (filtros?.estado) {
      conditions.push(eq(comprobantes.estado, filtros.estado));
    }

    const rows = await this.db
      .select()
      .from(comprobantes)
      .where(and(...conditions))
      .orderBy(desc(comprobantes.createdAt))
      .limit(filtros?.limite ?? 50);

    return this.hydrateComprobantes(rows);
  }

  async buscarComprobantePorNumero(nro: number, ptoVta?: number): Promise<ComprobanteRecord | null> {
    const conditions = [
      eq(comprobantes.emisorId, this.emisorId),
      eq(comprobantes.estado, "emitido"),
      eq(comprobantes.cbteNro, nro),
    ];
    if (ptoVta !== undefined) {
      conditions.push(eq(comprobantes.ptoVta, ptoVta));
    }

    const rows = await this.db
      .select()
      .from(comprobantes)
      .where(and(...conditions))
      .limit(10);

    const hydrated = await this.hydrateComprobantes(rows);
    return (
      hydrated.find((c) => c.clase === "factura") ??
      hydrated.find((c) => c.clase === "nota_debito") ??
      hydrated[0] ??
      null
    );
  }

  async obtenerComprobante(id: string): Promise<ComprobanteRecord | null> {
    const rows = await this.db
      .select()
      .from(comprobantes)
      .where(and(eq(comprobantes.id, id), eq(comprobantes.emisorId, this.emisorId)))
      .limit(1);

    const hydrated = await this.hydrateComprobantes(rows);
    return hydrated[0] ?? null;
  }

  async cancelarBorrador(id: string): Promise<ComprobanteRecord> {
    const rec = await this.obtenerComprobante(id);
    if (!rec) {
      throw new Error("Comprobante no encontrado.");
    }
    if (rec.estado !== "borrador") {
      throw new Error(`No se puede descartar un comprobante en estado "${rec.estado}".`);
    }

    await this.db
      .update(comprobantes)
      .set({ estado: "cancelado" })
      .where(and(eq(comprobantes.id, id), eq(comprobantes.emisorId, this.emisorId)));

    await this.db.insert(auditLogs).values({
      emisorId: this.emisorId,
      comprobanteId: id,
      actor: "usuario",
      action: "borrador_descartado",
    });

    const updated = await this.obtenerComprobante(id);
    if (!updated) throw new Error("Error leyendo borrador cancelado.");
    return updated;
  }

  /**
   * ÚNICO camino que autoriza y emite un comprobante en ARCA (o sandbox persistido en Postgres).
   * Exige pertenencia al `emisorId` autenticado e idempotencia respaldada por PostgreSQL.
   */
  async confirmarYEmitir(id: string): Promise<{
    comprobante: ComprobanteRecord;
    emision: EmisionResultado;
    modo: "arca-real" | "sandbox-demo";
  }> {
    const rec = await this.obtenerComprobante(id);
    if (!rec) {
      throw new Error("Borrador no encontrado.");
    }

    if (rec.estado === "emitido" && rec.cae && rec.cbteNro) {
      return {
        comprobante: rec,
        emision: {
          letra: rec.letra,
          cbteTipo: rec.cbteTipo,
          ptoVta: rec.ptoVta,
          cbteNro: rec.cbteNro,
          cae: rec.cae,
          caeFchVto: rec.caeFchVto ?? "",
          impNeto: rec.impNeto,
          impIVA: rec.impIVA,
          impTotal: rec.impTotal,
          qrUrl: rec.qrUrl ?? "",
          recuperadoDeArca: true,
        },
        modo: this.arcaClient ? "arca-real" : "sandbox-demo",
      };
    }

    if (rec.estado !== "borrador") {
      throw new Error(`Solo se pueden confirmar borradores (estado actual: "${rec.estado}").`);
    }

    const emisor = await this.getEmisor();
    const arcaAdapter = this.arcaClient
      ? this.arcaClient.forCuit(emisor.cuit)
      : this.createDbSandboxArcaAdapter(emisor.cuit);

    const emision = await emitirConIdempotencia({
      arca: arcaAdapter,
      idempotencyKey: rec.id,
      lockProvider: this.lockProvider,
      stateStore: this.stateStore,
      borrador: {
        emisor: {
          cuit: emisor.cuit,
          condicionIva: emisor.condicionIva,
          ptoVta: rec.ptoVta,
        },
        receptor: rec.receptor,
        clase: rec.clase,
        concepto: rec.concepto,
        fechaEmision: rec.fechaEmision,
        fechaServicioDesde: rec.fechaServicioDesde,
        fechaServicioHasta: rec.fechaServicioHasta,
        fechaVtoPago: rec.fechaVtoPago,
        moneda: rec.moneda,
        cotizacion: rec.cotizacion,
        preciosIncluyenIva: rec.preciosIncluyenIva,
        items: rec.items,
        tributos: rec.tributos,
        comprobantesAsociados: rec.comprobantesAsociados,
      },
    });

    const now = new Date();
    await this.db
      .update(comprobantes)
      .set({
        estado: "emitido",
        cbteNro: emision.cbteNro,
        cae: emision.cae,
        caeFchVto: emision.caeFchVto,
        qrUrl: emision.qrUrl,
        confirmedAt: now,
      })
      .where(and(eq(comprobantes.id, rec.id), eq(comprobantes.emisorId, this.emisorId)));

    await this.db.insert(auditLogs).values({
      emisorId: this.emisorId,
      comprobanteId: rec.id,
      actor: "usuario",
      action: "confirmado_y_emitido",
      detail: `Nro ${String(emision.ptoVta).padStart(4, "0")}-${String(emision.cbteNro).padStart(8, "0")} | CAE ${emision.cae}`,
    });

    const updated = await this.obtenerComprobante(rec.id);
    if (!updated) throw new Error("Error cargando comprobante emitido.");

    const modo = this.arcaClient ? "arca-real" : "sandbox-demo";
    await dispatchOutgoingWebhook({
      db: this.db,
      emisorId: this.emisorId,
      event: "comprobante.emitido",
      fetchImpl: this.webhookFetch,
      payload: {
        comprobanteId: updated.id,
        clase: updated.clase,
        letra: updated.letra,
        cbteTipo: updated.cbteTipo,
        ptoVta: updated.ptoVta,
        cbteNro: updated.cbteNro,
        numeroFormateado: `${String(updated.ptoVta).padStart(4, "0")}-${String(updated.cbteNro ?? 0).padStart(8, "0")}`,
        fechaEmision: updated.fechaEmision,
        cae: updated.cae,
        caeFchVto: updated.caeFchVto,
        impNeto: updated.impNeto,
        impIVA: updated.impIVA,
        impTotal: updated.impTotal,
        moneda: updated.moneda,
        receptor: updated.receptor,
        items: updated.items,
        pdfPath: `/api/comprobantes/${updated.id}/pdf`,
        qrUrl: updated.qrUrl,
        modo,
      },
    });

    return {
      comprobante: updated,
      emision,
      modo,
    };
  }

  async resumenFacturacion(
    periodo: "mes_actual" | "mes_anterior" | "trimestre" | "anio",
  ): Promise<ResumenFacturacion> {
    const [emisor, emitidos] = await Promise.all([
      this.getEmisor(),
      this.db
        .select()
        .from(comprobantes)
        .where(and(eq(comprobantes.emisorId, this.emisorId), eq(comprobantes.estado, "emitido"))),
    ]);

    const facturas = emitidos.filter((c) => c.clase !== "nota_credito");
    const ncs = emitidos.filter((c) => c.clase === "nota_credito");

    const totalFacturadoBruto = facturas.reduce((acc, c) => acc + c.impTotal, 0);
    const totalNotasCredito = ncs.reduce((acc, c) => acc + c.impTotal, 0);
    const totalNetoPeriodo = Math.max(0, totalFacturadoBruto - totalNotasCredito);

    const acumuladoUltimos12Meses = totalNetoPeriodo;
    const tope = emisor.topeAnualMonotributo;
    const porcentaje = tope ? Math.round((acumuladoUltimos12Meses / tope) * 100) : undefined;

    return {
      periodo,
      cantidadEmitidos: facturas.length,
      cantidadNotasCredito: ncs.length,
      totalFacturadoBruto,
      totalNotasCredito,
      totalNetoPeriodo,
      acumuladoUltimos12Meses,
      categoriaMonotributo: emisor.categoriaMonotributo,
      topeAnualMonotributo: tope,
      porcentajeTopeMonotributo: porcentaje,
    };
  }

  private createDbSandboxArcaAdapter(
    cuit: string,
  ): Pick<ArcaClient, "cuit" | "ultimoAutorizado" | "solicitarCae" | "consultarComprobante"> {
    return {
      cuit,
      ultimoAutorizado: async (ptoVta, cbteTipo) => {
        const [seq] = await this.db
          .select({ ultimoNro: sandboxSecuencias.ultimoNro })
          .from(sandboxSecuencias)
          .where(
            and(
              eq(sandboxSecuencias.emisorId, this.emisorId),
              eq(sandboxSecuencias.ptoVta, ptoVta),
              eq(sandboxSecuencias.cbteTipo, Number(cbteTipo)),
            ),
          )
          .limit(1);
        return seq?.ultimoNro ?? 0;
      },
      consultarComprobante: async (
        ptoVta,
        cbteTipo,
        cbteNro,
      ): Promise<ComprobanteConsultado | null> => {
        const [found] = await this.db
          .select()
          .from(comprobantes)
          .where(
            and(
              eq(comprobantes.emisorId, this.emisorId),
              eq(comprobantes.estado, "emitido"),
              eq(comprobantes.ptoVta, ptoVta),
              eq(comprobantes.cbteTipo, Number(cbteTipo)),
              eq(comprobantes.cbteNro, cbteNro),
            ),
          )
          .limit(1);

        if (!found || !found.cae) return null;
        return {
          ptoVta: found.ptoVta,
          cbteTipo: found.cbteTipo,
          cbteDesde: cbteNro,
          cbteHasta: cbteNro,
          cbteFch: found.fechaEmision,
          concepto: found.concepto,
          docTipo: found.receptorDocTipo,
          docNro: found.receptorDocNro,
          impTotal: found.impTotal,
          impNeto: found.impNeto,
          impIVA: found.impIVA,
          monId: found.moneda,
          monCotiz: found.cotizacion,
          resultado: "A",
          codAutorizacion: found.cae,
          emisionTipo: "CAE",
          fchVto: found.caeFchVto ?? "",
          fchProceso: found.createdAt.toISOString(),
          observaciones: [],
        };
      },
      solicitarCae: async (req) => {
        const det = req.detalles[0]!;
        await this.db
          .insert(sandboxSecuencias)
          .values({
            emisorId: this.emisorId,
            ptoVta: req.ptoVta,
            cbteTipo: Number(req.cbteTipo),
            ultimoNro: det.cbteDesde,
          })
          .onConflictDoUpdate({
            target: [
              sandboxSecuencias.emisorId,
              sandboxSecuencias.ptoVta,
              sandboxSecuencias.cbteTipo,
            ],
            set: { ultimoNro: det.cbteDesde },
          });

        const cae = `76${String(Date.now()).slice(-10)}${String(det.cbteDesde).padStart(2, "0").slice(-2)}`;
        const caeFchVto = addDaysYyyymmdd(det.cbteFch, 10);

        return {
          cuit,
          ptoVta: req.ptoVta,
          cbteTipo: Number(req.cbteTipo),
          fchProceso: `${det.cbteFch}120000`,
          resultado: "A",
          reproceso: "N",
          detalles: [
            {
              concepto: det.concepto,
              docTipo: det.docTipo,
              docNro: String(det.docNro),
              cbteDesde: det.cbteDesde,
              cbteHasta: det.cbteHasta,
              cbteFch: det.cbteFch,
              resultado: "A",
              cae,
              caeFchVto,
              observaciones: [],
            },
          ],
          observaciones: [],
          errores: [],
          eventos: [],
        };
      },
    };
  }

  private mapCliente(row: typeof clientes.$inferSelect): ClienteRecord {
    return {
      id: row.id,
      nombre: row.nombre,
      docTipo: row.docTipo as DocTipo,
      docNro: row.docNro,
      condicionIvaId: row.condicionIvaId as CondicionIvaReceptorId,
      email: row.email ?? undefined,
      domicilio: row.domicilio ?? undefined,
      notas: row.notas ?? undefined,
    };
  }

  private async hydrateComprobantes(
    rows: Array<typeof comprobantes.$inferSelect>,
  ): Promise<ComprobanteRecord[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);

    const [itemsRows, auditRows] = await Promise.all([
      this.db
        .select()
        .from(comprobanteItems)
        .where(inArray(comprobanteItems.comprobanteId, ids))
        .orderBy(asc(comprobanteItems.orden)),
      this.db
        .select()
        .from(auditLogs)
        .where(inArray(auditLogs.comprobanteId, ids))
        .orderBy(asc(auditLogs.createdAt)),
    ]);

    const itemsByCmp = new Map<string, Array<typeof comprobanteItems.$inferSelect>>();
    for (const item of itemsRows) {
      const arr = itemsByCmp.get(item.comprobanteId) ?? [];
      arr.push(item);
      itemsByCmp.set(item.comprobanteId, arr);
    }

    const auditsByCmp = new Map<string, AuditEntry[]>();
    for (const a of auditRows) {
      if (!a.comprobanteId) continue;
      const arr = auditsByCmp.get(a.comprobanteId) ?? [];
      arr.push({
        at: a.createdAt.toISOString(),
        actor: a.actor as AuditEntry["actor"],
        action: a.action,
        detail: a.detail ?? undefined,
      });
      auditsByCmp.set(a.comprobanteId, arr);
    }

    return rows.map((row) => ({
      id: row.id,
      estado: row.estado as EstadoComprobante,
      clase: row.clase as ClaseDocumento,
      letra: row.letra as LetraComprobante,
      cbteTipo: row.cbteTipo as CbteTipo,
      ptoVta: row.ptoVta,
      cbteNro: row.cbteNro ?? undefined,
      concepto: row.concepto as Concepto,
      fechaEmision: row.fechaEmision,
      fechaServicioDesde: row.fechaServicioDesde ?? undefined,
      fechaServicioHasta: row.fechaServicioHasta ?? undefined,
      fechaVtoPago: row.fechaVtoPago ?? undefined,
      moneda: row.moneda,
      cotizacion: row.cotizacion,
      preciosIncluyenIva: row.preciosIncluyenIva,
      condicionVenta: row.condicionVenta ?? "Contado",
      receptor: {
        clienteId: row.clienteId ?? undefined,
        nombre: row.receptorNombre,
        docTipo: row.receptorDocTipo as DocTipo,
        docNro: row.receptorDocNro,
        condicionIvaId: row.receptorCondicionIvaId as CondicionIvaReceptorId,
        email: row.receptorEmail ?? undefined,
        domicilio: row.receptorDomicilio ?? undefined,
      },
      items: (itemsByCmp.get(row.id) ?? []).map((it) => ({
        descripcion: it.descripcion,
        cantidad: it.cantidad,
        unidadMedida: it.unidadMedida ?? "unidades",
        precioUnitario: it.precioUnitario,
        bonificacionPct: it.bonificacionPct ?? 0,
        alicuotaIvaId: it.alicuotaIvaId as AlicuotaIvaId,
      })),
      impNeto: row.impNeto,
      impTotConc: row.impTotConc ?? 0,
      impOpEx: row.impOpEx ?? 0,
      impIVA: row.impIVA,
      impTrib: row.impTrib ?? 0,
      impTotal: row.impTotal,
      tributos: row.tributos ?? undefined,
      comprobantesAsociados: row.comprobantesAsociados ?? undefined,
      cae: row.cae ?? undefined,
      caeFchVto: row.caeFchVto ?? undefined,
      qrUrl: row.qrUrl ?? undefined,
      motivo: row.motivo ?? undefined,
      createdAt: row.createdAt.toISOString(),
      confirmedAt: row.confirmedAt?.toISOString(),
      auditLog: auditsByCmp.get(row.id) ?? [],
    }));
  }
}
