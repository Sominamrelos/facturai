import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  AgentStore,
  ClienteRecord,
  ComprobanteRecord,
  EmisorProfile,
  EstadoComprobante,
  ResumenFacturacion,
} from "@facturai/agent";
import {
  ArcaClient,
  buildArcaQrUrl,
  CBTE_TIPO,
  CONCEPTO,
  CONDICION_IVA_RECEPTOR,
  DOC_TIPO,
  MONEDA,
  normalizeCuit,
  type ArcaEnvironment,
  type ComprobanteConsultado,
  type PersonaPadron,
} from "@facturai/arca";
import {
  emitirConIdempotencia,
  InMemoryEmissionStateStore,
  InMemoryLockProvider,
  type EmisionResultado,
} from "@facturai/invoicing";

interface PersistedWorkspace {
  emisor: EmisorProfile;
  clientes: ClienteRecord[];
  comprobantes: ComprobanteRecord[];
  sandboxSequences: Record<string, number>;
}

const DATA_FILE = path.resolve(process.cwd(), ".data/workspace.json");

function createSeedWorkspace(): PersistedWorkspace {
  const emisor: EmisorProfile = {
    cuit: "27361234567",
    razonSocial: "Lucía Fernández",
    condicionIva: "monotributo",
    condicionIvaLabel: "Responsable Monotributo",
    ptoVta: 3,
    categoriaMonotributo: "D",
    topeAnualMonotributo: 20_800_000,
    domicilio: "Av. Santa Fe 2450, CABA",
    inicioActividades: "01/03/2022",
  };

  const clientes: ClienteRecord[] = [
    {
      id: "cli-juan-perez",
      nombre: "Juan Pérez",
      docTipo: DOC_TIPO.CUIT,
      docNro: "20345678914",
      condicionIvaId: CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO,
      email: "juan.perez@estudio.com.ar",
      domicilio: "Thames 1420, CABA",
    },
    {
      id: "cli-juan-gomez",
      nombre: "Juan Gómez",
      docTipo: DOC_TIPO.CUIT,
      docNro: "20289123459",
      condicionIvaId: CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
      email: "jgomez@nexo.com.ar",
      domicilio: "Bv. Oroño 880, Rosario",
    },
    {
      id: "cli-estudio-norte",
      nombre: "Estudio Norte SRL",
      docTipo: DOC_TIPO.CUIT,
      docNro: "30715432109",
      condicionIvaId: CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
      email: "administracion@estudionorte.com.ar",
      domicilio: "Av. del Libertador 4980, CABA",
    },
    {
      id: "cli-sofia-martinez",
      nombre: "Sofía Martínez",
      docTipo: DOC_TIPO.DNI,
      docNro: "38452190",
      condicionIvaId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
      email: "sofia.martinez@mail.com",
    },
  ];

  const makeIssued = (
    nro: number,
    fecha: string,
    desde: string,
    hasta: string,
    cliente: ClienteRecord,
    desc: string,
    total: number,
    cae: string,
    caeVto: string,
  ): ComprobanteRecord => {
    const qrUrl = buildArcaQrUrl({
      fecha,
      cuitEmisor: emisor.cuit,
      ptoVta: emisor.ptoVta,
      tipoCmp: CBTE_TIPO.FACTURA_C,
      nroCmp: nro,
      importe: total,
      moneda: MONEDA.PESOS,
      cotizacion: 1,
      tipoDocRec: cliente.docTipo,
      nroDocRec: cliente.docNro,
      cae,
    });

    return {
      id: `cmp-${nro}`,
      estado: "emitido",
      clase: "factura",
      letra: "C",
      cbteTipo: CBTE_TIPO.FACTURA_C,
      ptoVta: emisor.ptoVta,
      cbteNro: nro,
      concepto: CONCEPTO.SERVICIOS,
      fechaEmision: fecha,
      fechaServicioDesde: desde,
      fechaServicioHasta: hasta,
      fechaVtoPago: fecha,
      moneda: MONEDA.PESOS,
      cotizacion: 1,
      preciosIncluyenIva: true,
      receptor: {
        clienteId: cliente.id,
        nombre: cliente.nombre,
        docTipo: cliente.docTipo,
        docNro: cliente.docNro,
        condicionIvaId: cliente.condicionIvaId,
        email: cliente.email,
      },
      items: [{ descripcion: desc, cantidad: 1, precioUnitario: total, alicuotaIvaId: 5 }],
      impNeto: total,
      impIVA: 0,
      impTotal: total,
      cae,
      caeFchVto: caeVto,
      qrUrl,
      createdAt: `${fecha.slice(0, 4)}-${fecha.slice(4, 6)}-${fecha.slice(6, 8)}T14:20:00Z`,
      confirmedAt: `${fecha.slice(0, 4)}-${fecha.slice(4, 6)}-${fecha.slice(6, 8)}T14:20:42Z`,
      auditLog: [
        {
          at: `${fecha.slice(0, 4)}-${fecha.slice(4, 6)}-${fecha.slice(6, 8)}T14:20:00Z`,
          actor: "agente",
          action: "borrador_creado",
        },
        {
          at: `${fecha.slice(0, 4)}-${fecha.slice(4, 6)}-${fecha.slice(6, 8)}T14:20:42Z`,
          actor: "usuario",
          action: "confirmado_y_emitido",
          detail: `CAE ${cae}`,
        },
      ],
    };
  };

  const comprobantes: ComprobanteRecord[] = [
    makeIssued(
      124,
      "20261204",
      "20261101",
      "20261130",
      clientes[2]!,
      "Diseño de sistema de componentes – sprint noviembre",
      640_000,
      "76491827364510",
      "20261214",
    ),
    makeIssued(
      123,
      "20261202",
      "20261101",
      "20261130",
      clientes[0]!,
      "Consultoría técnica de arquitectura – noviembre",
      320_000,
      "76479102837465",
      "20261212",
    ),
    makeIssued(
      122,
      "20261118",
      "20261101",
      "20261115",
      clientes[1]!,
      "Auditoría UX y prototipo interactivo",
      490_000,
      "76450192837412",
      "20261128",
    ),
  ];

  return {
    emisor,
    clientes,
    comprobantes,
    sandboxSequences: {
      [`${emisor.ptoVta}:${CBTE_TIPO.FACTURA_C}`]: 124,
      [`${emisor.ptoVta}:${CBTE_TIPO.NOTA_CREDITO_C}`]: 7,
    },
  };
}

function addDaysYyyymmdd(yyyymmdd: string, days: number): string {
  const y = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6)) - 1;
  const d = Number(yyyymmdd.slice(6, 8));
  const dt = new Date(Date.UTC(y, m, d + days));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())}`;
}

export class FacturaiWorkspaceStore implements AgentStore {
  private data: PersistedWorkspace | null = null;
  private readonly lockProvider = new InMemoryLockProvider();
  private readonly emissionState = new InMemoryEmissionStateStore();
  private realArcaClientPromise: Promise<ArcaClient | null> | null = null;

  private async load(): Promise<PersistedWorkspace> {
    if (this.data) return this.data;
    try {
      const raw = await fs.readFile(DATA_FILE, "utf8");
      this.data = JSON.parse(raw) as PersistedWorkspace;
      return this.data;
    } catch {
      this.data = createSeedWorkspace();
      await this.persist();
      return this.data;
    }
  }

  private async persist(): Promise<void> {
    if (!this.data) return;
    await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
    await fs.writeFile(DATA_FILE, JSON.stringify(this.data, null, 2), "utf8");
  }

  private async getRealArcaClient(): Promise<ArcaClient | null> {
    if (this.realArcaClientPromise) return this.realArcaClientPromise;

    this.realArcaClientPromise = (async () => {
      const certPath = process.env.ARCA_CERT_PATH;
      const keyPath = process.env.ARCA_KEY_PATH;
      const cuit = process.env.ARCA_CUIT;
      if (!certPath || !keyPath || !cuit) return null;

      const rootDir = path.resolve(process.cwd(), "../..");
      const resolvedCert = path.resolve(/*turbopackIgnore: true*/ rootDir, certPath);
      const resolvedKey = path.resolve(/*turbopackIgnore: true*/ rootDir, keyPath);

      try {
        await Promise.all([fs.access(resolvedCert), fs.access(resolvedKey)]);
      } catch {
        return null;
      }

      const env = (process.env.ARCA_ENV as ArcaEnvironment | undefined) ?? "homologacion";
      const cacheDir = path.resolve(
        /*turbopackIgnore: true*/ rootDir,
        process.env.ARCA_TICKET_CACHE_DIR ?? ".arca-cache",
      );

      return ArcaClient.fromFiles({
        env,
        cuit,
        certPath: resolvedCert,
        keyPath: resolvedKey,
        ticketCacheDir: cacheDir,
      });
    })();

    return this.realArcaClientPromise;
  }

  async getRuntimeInfo(): Promise<{
    arcaMode: "arca-homologacion" | "arca-produccion" | "sandbox-demo";
    llmConfigured: boolean;
    llmProvider: string;
  }> {
    const real = await this.getRealArcaClient();
    const arcaMode = real
      ? real.env === "produccion"
        ? "arca-produccion"
        : "arca-homologacion"
      : "sandbox-demo";

    const llmProvider = process.env.GOOGLE_GENERATIVE_AI_API_KEY
      ? "Gemini"
      : process.env.OPENAI_API_KEY
        ? "OpenAI"
        : process.env.ANTHROPIC_API_KEY
          ? "Claude"
          : "Demo local";

    return {
      arcaMode,
      llmConfigured: llmProvider !== "Demo local",
      llmProvider,
    };
  }

  async getEmisor(): Promise<EmisorProfile> {
    const db = await this.load();
    return db.emisor;
  }

  async buscarClientes(query: string): Promise<ClienteRecord[]> {
    const db = await this.load();
    const q = query.trim().toLowerCase();
    if (!q) return [...db.clientes];
    const qDigits = q.replace(/[^0-9]/g, "");
    return db.clientes.filter(
      (c) =>
        c.nombre.toLowerCase().includes(q) ||
        (c.email?.toLowerCase().includes(q) ?? false) ||
        (qDigits.length >= 4 && c.docNro.includes(qDigits)),
    );
  }

  async guardarCliente(input: Omit<ClienteRecord, "id"> & { id?: string }): Promise<ClienteRecord> {
    const db = await this.load();
    const record: ClienteRecord = {
      ...input,
      id: input.id ?? `cli-${crypto.randomUUID().slice(0, 8)}`,
      docNro: normalizeCuit(input.docNro) || "0",
    };
    const idx = db.clientes.findIndex((c) => c.id === record.id);
    if (idx >= 0) {
      db.clientes[idx] = record;
    } else {
      db.clientes.unshift(record);
    }
    await this.persist();
    return record;
  }

  async consultarCuitPadron(cuit: string): Promise<PersonaPadron> {
    const clean = normalizeCuit(cuit);
    const real = await this.getRealArcaClient();
    if (real) {
      return real.consultarPersona(clean);
    }

    const db = await this.load();
    const existing = db.clientes.find((c) => c.docNro === clean);
    if (existing) {
      return {
        cuit: clean,
        tipoPersona: clean.startsWith("30") || clean.startsWith("33") ? "JURIDICA" : "FISICA",
        nombreCompleto: existing.nombre,
        estadoClave: "ACTIVO",
        domicilioFiscal: existing.domicilio ? { direccion: existing.domicilio } : undefined,
        esMonotributista: existing.condicionIvaId === CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO,
        esResponsableInscripto:
          existing.condicionIvaId === CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
        esExentoIva: existing.condicionIvaId === CONDICION_IVA_RECEPTOR.IVA_SUJETO_EXENTO,
        condicionIvaReceptorId: existing.condicionIvaId,
        impuestosActivos: [],
        errores: [],
      };
    }

    const isJuridica = clean.startsWith("30") || clean.startsWith("33") || clean.startsWith("34");
    return {
      cuit: clean,
      tipoPersona: isJuridica ? "JURIDICA" : "FISICA",
      nombreCompleto: isJuridica ? `EMPRESA DEMO ${clean.slice(-4)} S.A.` : `CONTRIBUYENTE ${clean.slice(-4)}`,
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
    const db = await this.load();
    const now = new Date().toISOString();
    const record: ComprobanteRecord = {
      ...draft,
      id: `cmp-${crypto.randomUUID().slice(0, 8)}`,
      createdAt: now,
      auditLog: [
        {
          at: now,
          actor: "agente",
          action: "borrador_creado",
          detail: `${draft.clase} ${draft.letra} por $${draft.impTotal}`,
        },
      ],
    };
    db.comprobantes.unshift(record);
    await this.persist();
    return record;
  }

  async listarComprobantes(filtros?: {
    estado?: EstadoComprobante;
    limite?: number;
  }): Promise<ComprobanteRecord[]> {
    const db = await this.load();
    let list = [...db.comprobantes];
    if (filtros?.estado) {
      list = list.filter((c) => c.estado === filtros.estado);
    }
    if (filtros?.limite) {
      list = list.slice(0, filtros.limite);
    }
    return list;
  }

  async buscarComprobantePorNumero(nro: number, ptoVta?: number): Promise<ComprobanteRecord | null> {
    const db = await this.load();
    return (
      db.comprobantes.find(
        (c) =>
          c.estado === "emitido" &&
          c.cbteNro === nro &&
          (ptoVta === undefined || c.ptoVta === ptoVta),
      ) ?? null
    );
  }

  async obtenerComprobante(id: string): Promise<ComprobanteRecord | null> {
    const db = await this.load();
    return db.comprobantes.find((c) => c.id === id) ?? null;
  }

  async cancelarBorrador(id: string): Promise<ComprobanteRecord> {
    const db = await this.load();
    const rec = db.comprobantes.find((c) => c.id === id);
    if (!rec) {
      throw new Error("Comprobante no encontrado.");
    }
    if (rec.estado !== "borrador") {
      throw new Error(`No se puede cancelar un comprobante en estado "${rec.estado}".`);
    }
    rec.estado = "cancelado";
    rec.auditLog.push({
      at: new Date().toISOString(),
      actor: "usuario",
      action: "borrador_descartado",
    });
    await this.persist();
    return rec;
  }

  /**
   * ÚNICO método que emite un comprobante en ARCA (o sandbox de homologación).
   * Se invoca exclusivamente desde el endpoint HTTP disparado por el botón "Confirmar" del usuario.
   */
  async confirmarYEmitir(id: string): Promise<{
    comprobante: ComprobanteRecord;
    emision: EmisionResultado;
    modo: "arca-real" | "sandbox-demo";
  }> {
    const db = await this.load();
    const rec = db.comprobantes.find((c) => c.id === id);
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
        modo: (await this.getRealArcaClient()) ? "arca-real" : "sandbox-demo",
      };
    }
    if (rec.estado !== "borrador") {
      throw new Error(`Solo se pueden confirmar borradores (estado actual: "${rec.estado}").`);
    }

    const realClient = await this.getRealArcaClient();

    // Adaptador compatible con ArcaClient para emitir en sandbox cuando no hay certificado en disco
    const arcaAdapter: Pick<
      ArcaClient,
      "cuit" | "ultimoAutorizado" | "solicitarCae" | "consultarComprobante"
    > = realClient ?? {
      cuit: db.emisor.cuit,
      ultimoAutorizado: async (ptoVta, cbteTipo) => {
        const key = `${ptoVta}:${cbteTipo}`;
        return db.sandboxSequences[key] ?? 0;
      },
      consultarComprobante: async (ptoVta, cbteTipo, cbteNro): Promise<ComprobanteConsultado | null> => {
        const found = db.comprobantes.find(
          (c) =>
            c.estado === "emitido" &&
            c.ptoVta === ptoVta &&
            c.cbteTipo === cbteTipo &&
            c.cbteNro === cbteNro,
        );
        if (!found || !found.cae) return null;
        return {
          ptoVta: found.ptoVta,
          cbteTipo: found.cbteTipo,
          cbteDesde: cbteNro,
          cbteHasta: cbteNro,
          cbteFch: found.fechaEmision,
          concepto: found.concepto,
          docTipo: found.receptor.docTipo,
          docNro: found.receptor.docNro,
          impTotal: found.impTotal,
          impNeto: found.impNeto,
          impIVA: found.impIVA,
          monId: found.moneda,
          monCotiz: found.cotizacion,
          resultado: "A",
          codAutorizacion: found.cae,
          emisionTipo: "CAE",
          fchVto: found.caeFchVto ?? "",
          fchProceso: new Date().toISOString(),
          observaciones: [],
        };
      },
      solicitarCae: async (req) => {
        const det = req.detalles[0]!;
        const key = `${req.ptoVta}:${req.cbteTipo}`;
        db.sandboxSequences[key] = det.cbteDesde;
        const cae = `76${String(Date.now()).slice(-10)}${String(det.cbteDesde).padStart(2, "0").slice(-2)}`;
        const caeFchVto = addDaysYyyymmdd(det.cbteFch, 10);
        return {
          cuit: db.emisor.cuit,
          ptoVta: req.ptoVta,
          cbteTipo: req.cbteTipo,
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

    const emision = await emitirConIdempotencia({
      arca: arcaAdapter,
      idempotencyKey: rec.id,
      lockProvider: this.lockProvider,
      stateStore: this.emissionState,
      borrador: {
        emisor: {
          cuit: db.emisor.cuit,
          condicionIva: db.emisor.condicionIva,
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
        comprobantesAsociados: rec.comprobantesAsociados,
      },
    });

    const now = new Date().toISOString();
    rec.estado = "emitido";
    rec.cbteNro = emision.cbteNro;
    rec.cae = emision.cae;
    rec.caeFchVto = emision.caeFchVto;
    rec.qrUrl = emision.qrUrl;
    rec.confirmedAt = now;
    rec.auditLog.push({
      at: now,
      actor: "usuario",
      action: "confirmado_y_emitido",
      detail: `Nro ${String(emision.ptoVta).padStart(4, "0")}-${String(emision.cbteNro).padStart(8, "0")} | CAE ${emision.cae}`,
    });

    await this.persist();
    return {
      comprobante: rec,
      emision,
      modo: realClient ? "arca-real" : "sandbox-demo",
    };
  }

  async resumenFacturacion(
    periodo: "mes_actual" | "mes_anterior" | "trimestre" | "anio",
  ): Promise<ResumenFacturacion> {
    const db = await this.load();
    const emitidos = db.comprobantes.filter((c) => c.estado === "emitido");
    const facturas = emitidos.filter((c) => c.clase !== "nota_credito");
    const ncs = emitidos.filter((c) => c.clase === "nota_credito");

    const totalFacturadoBruto = facturas.reduce((acc, c) => acc + c.impTotal, 0);
    const totalNotasCredito = ncs.reduce((acc, c) => acc + c.impTotal, 0);
    const totalNetoPeriodo = Math.max(0, totalFacturadoBruto - totalNotasCredito);

    // Base histórica simulada de los meses previos para mostrar el indicador realista del tope anual
    const historicoPrevio12m = 13_450_000;
    const acumuladoUltimos12Meses = historicoPrevio12m + totalNetoPeriodo;
    const tope = db.emisor.topeAnualMonotributo;
    const porcentaje = tope ? Math.round((acumuladoUltimos12Meses / tope) * 100) : undefined;

    return {
      periodo,
      cantidadEmitidos: facturas.length,
      cantidadNotasCredito: ncs.length,
      totalFacturadoBruto,
      totalNotasCredito,
      totalNetoPeriodo,
      acumuladoUltimos12Meses,
      categoriaMonotributo: db.emisor.categoriaMonotributo,
      topeAnualMonotributo: tope,
      porcentajeTopeMonotributo: porcentaje,
    };
  }
}

const globalForStore = globalThis as unknown as { __facturaiStore?: FacturaiWorkspaceStore };

export function getWorkspaceStore(): FacturaiWorkspaceStore {
  if (!globalForStore.__facturaiStore) {
    globalForStore.__facturaiStore = new FacturaiWorkspaceStore();
  }
  return globalForStore.__facturaiStore;
}
