import { CBTE_TIPO, CONCEPTO, CONDICION_IVA_RECEPTOR, DOC_TIPO, MONEDA } from "@facturai/arca";
import { describe, expect, it } from "vitest";
import {
  createFacturaiTools,
  runFacturaiAgent,
  type AgentStore,
  type ClienteRecord,
  type ComprobanteRecord,
  type EmisorProfile,
} from "../src/index";

function createTestStore(): { store: AgentStore; comprobantes: ComprobanteRecord[] } {
  const emisor: EmisorProfile = {
    cuit: "33693450239",
    razonSocial: "Lucía Fernández",
    condicionIva: "monotributo",
    condicionIvaLabel: "Responsable Monotributo",
    ptoVta: 3,
    categoriaMonotributo: "D",
    topeAnualMonotributo: 20_800_000,
  };

  const clientes: ClienteRecord[] = [
    {
      id: "cli-1",
      nombre: "Juan Pérez",
      docTipo: DOC_TIPO.CUIT,
      docNro: "30500001735",
      condicionIvaId: CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO,
      email: "juan@perez.com.ar",
    },
    {
      id: "cli-2",
      nombre: "Juan Gómez",
      docTipo: DOC_TIPO.CUIT,
      docNro: "33693450239",
      condicionIvaId: CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
      email: "juan@gomez.com.ar",
    },
    {
      id: "cli-3",
      nombre: "Estudio Norte SRL",
      docTipo: DOC_TIPO.CUIT,
      docNro: "30500001735",
      condicionIvaId: CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
      email: "admin@estudionorte.com.ar",
    },
  ];

  const comprobantes: ComprobanteRecord[] = [
    {
      id: "cmp-124",
      estado: "emitido",
      clase: "factura",
      letra: "C",
      cbteTipo: CBTE_TIPO.FACTURA_C,
      ptoVta: 3,
      cbteNro: 124,
      concepto: CONCEPTO.SERVICIOS,
      fechaEmision: "20261128",
      fechaServicioDesde: "20261101",
      fechaServicioHasta: "20261130",
      fechaVtoPago: "20261128",
      moneda: MONEDA.PESOS,
      cotizacion: 1,
      preciosIncluyenIva: true,
      receptor: {
        clienteId: "cli-1",
        nombre: "Juan Pérez",
        docTipo: DOC_TIPO.CUIT,
        docNro: "30500001735",
        condicionIvaId: CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO,
      },
      items: [{ descripcion: "Consultoría octubre", cantidad: 1, precioUnitario: 120000, alicuotaIvaId: 5 }],
      impNeto: 120000,
      impIVA: 0,
      impTotal: 120000,
      cae: "76501234567890",
      caeFchVto: "20261208",
      createdAt: "2026-11-28T15:00:00Z",
      confirmedAt: "2026-11-28T15:01:00Z",
      auditLog: [],
    },
  ];

  let nextId = 200;

  const store: AgentStore = {
    getEmisor: async () => emisor,
    buscarClientes: async (q) => {
      const term = q.trim().toLowerCase();
      if (!term) return clientes;
      return clientes.filter(
        (c) =>
          c.nombre.toLowerCase().includes(term) ||
          c.docNro.includes(term.replace(/[^0-9]/g, "") || "__none__"),
      );
    },
    guardarCliente: async (input) => {
      const created: ClienteRecord = { ...input, id: `cli-${++nextId}` };
      clientes.push(created);
      return created;
    },
    consultarCuitPadron: async (cuit) => ({
      cuit,
      tipoPersona: "JURIDICA",
      nombreCompleto: "ACME ARGENTINA S.A.",
      razonSocial: "ACME ARGENTINA S.A.",
      estadoClave: "ACTIVO",
      esMonotributista: false,
      esResponsableInscripto: true,
      esExentoIva: false,
      condicionIvaReceptorId: CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
      impuestosActivos: [{ id: 30, descripcion: "IVA" }],
      errores: [],
    }),
    crearBorrador: async (draft) => {
      const rec: ComprobanteRecord = {
        ...draft,
        id: `draft-${++nextId}`,
        createdAt: new Date().toISOString(),
        auditLog: [{ at: new Date().toISOString(), actor: "agente", action: "borrador_creado" }],
      };
      comprobantes.unshift(rec);
      return rec;
    },
    listarComprobantes: async () => comprobantes,
    buscarComprobantePorNumero: async (nro) =>
      comprobantes.find((c) => c.cbteNro === nro && c.estado === "emitido") ?? null,
    obtenerComprobante: async (id) => comprobantes.find((c) => c.id === id) ?? null,
    resumenFacturacion: async (periodo) => ({
      periodo,
      cantidadEmitidos: 1,
      cantidadNotasCredito: 0,
      totalFacturadoBruto: 120000,
      totalNotasCredito: 0,
      totalNetoPeriodo: 120000,
      acumuladoUltimos12Meses: 17_200_000,
      categoriaMonotributo: "D",
      topeAnualMonotributo: 20_800_000,
      porcentajeTopeMonotributo: 83,
    }),
  };

  return { store, comprobantes };
}

describe("@facturai/agent", () => {
  it("por seguridad nunca expone una herramienta para emitir en ARCA", () => {
    const { store } = createTestStore();
    const tools = createFacturaiTools(store);
    const names = Object.keys(tools);

    expect(names).toContain("prepararFactura");
    expect(names).toContain("prepararNotaCredito");
    expect(names.some((n) => /emit|autoriz|cae/i.test(n))).toBe(false);
  });

  it("interpreta 'Facturale a Juan Pérez 85.000 por consultoría de noviembre' y crea borrador validado", async () => {
    const { store } = createTestStore();
    const res = await runFacturaiAgent({
      store,
      messages: [
        { role: "user", content: "Facturale a Juan Pérez 85.000 por consultoría de noviembre" },
      ],
    });

    expect(res.draftCreated).toBeDefined();
    expect(res.draftCreated?.estado).toBe("borrador");
    expect(res.draftCreated?.letra).toBe("C");
    expect(res.draftCreated?.cbteTipo).toBe(CBTE_TIPO.FACTURA_C);
    expect(res.draftCreated?.impTotal).toBe(85000);
    expect(res.draftCreated?.receptor.nombre).toBe("Juan Pérez");
    expect(res.draftCreated?.fechaServicioDesde).toMatch(/^\d{4}1101$/);
    expect(res.draftCreated?.fechaServicioHasta).toMatch(/^\d{4}1130$/);
  });

  it("pide desambiguación cuando hay más de un cliente que coincide con el nombre", async () => {
    const { store } = createTestStore();
    const res = await runFacturaiAgent({
      store,
      messages: [{ role: "user", content: "Facturale a Juan 50 lucas por diseño" }],
    });

    expect(res.draftCreated).toBeUndefined();
    expect(res.reply).toContain("Juan Pérez");
    expect(res.reply).toContain("Juan Gómez");
  });

  it("pregunta datos faltantes y nunca inventa montos", async () => {
    const { store } = createTestStore();
    const res = await runFacturaiAgent({
      store,
      messages: [{ role: "user", content: "Facturale a Estudio Norte SRL por soporte" }],
    });

    expect(res.draftCreated).toBeUndefined();
    expect(res.reply.toLowerCase()).toContain("monto");
  });

  it("prepara un borrador de Nota de Crédito asociada cuando el usuario pide anular una factura", async () => {
    const { store } = createTestStore();
    const res = await runFacturaiAgent({
      store,
      messages: [{ role: "user", content: "Anulá la factura 124" }],
    });

    expect(res.draftCreated).toBeDefined();
    expect(res.draftCreated?.clase).toBe("nota_credito");
    expect(res.draftCreated?.cbteTipo).toBe(CBTE_TIPO.NOTA_CREDITO_C);
    expect(res.draftCreated?.comprobantesAsociados?.[0]?.nro).toBe(124);
  });

  it("devuelve alerta del tope del monotributo en el resumen", async () => {
    const { store } = createTestStore();
    const res = await runFacturaiAgent({
      store,
      messages: [{ role: "user", content: "¿Cuánto facturé este mes y cómo vengo con el tope?" }],
    });

    expect(res.reply).toContain("83%");
    expect(res.reply).toContain("Cat. D");
  });

  it("captura condición de venta y domicilio del receptor en el borrador", async () => {
    const { store } = createTestStore();
    const res = await runFacturaiAgent({
      store,
      messages: [
        {
          role: "user",
          content:
            "Facturale a Juan Pérez 85.000 por consultoría, transferencia bancaria, domicilio Av. Santa Fe 2450",
        },
      ],
    });

    expect(res.draftCreated).toBeDefined();
    expect(res.draftCreated?.condicionVenta).toBe("Transferencia bancaria");
    expect(res.draftCreated?.receptor.domicilio).toBe("Av. Santa Fe 2450");
  });

  it("rechaza letra de factura incompatible con la condición IVA del emisor (Monotributista pidiendo Factura A)", async () => {
    const { store } = createTestStore();
    const res = await runFacturaiAgent({
      store,
      messages: [
        {
          role: "user",
          content: "Haceme una Factura A a Estudio Norte SRL 120.000 por soporte",
        },
      ],
    });

    expect(res.draftCreated).toBeUndefined();
    expect(res.reply).toContain("ARCA");
    expect(res.reply).toContain("C");
  });

  it("arma borrador con múltiples ítems, cantidades, bonificación y percepción IIBB", async () => {
    const { store } = createTestStore();
    const res = await runFacturaiAgent({
      store,
      messages: [
        {
          role: "user",
          content:
            "Facturale a Estudio Norte SRL 2 x Consultoría $40.000 + 3 horas Soporte $10.000, descuento 10%, percepción IIBB 3%, cuenta corriente",
        },
      ],
    });

    // Subtotal bruto = 80.000 + 30.000 = 110.000; con 10% bonif = 99.000; IIBB 3% = 2.970; Total = 101.970
    expect(res.draftCreated).toBeDefined();
    expect(res.draftCreated?.items).toHaveLength(2);
    expect(res.draftCreated?.items[0]?.cantidad).toBe(2);
    expect(res.draftCreated?.items[1]?.unidadMedida).toBe("horas");
    expect(res.draftCreated?.items[0]?.bonificacionPct).toBe(10);
    expect(res.draftCreated?.impNeto).toBe(99000);
    expect(res.draftCreated?.impTrib).toBe(2970);
    expect(res.draftCreated?.impTotal).toBe(101970);
    expect(res.draftCreated?.condicionVenta).toBe("Cuenta Corriente");
    expect(res.draftCreated?.tributos?.[0]?.alic).toBe(3);
  });

  it("no confunde número de domicilio con monto cuando falta el importe", async () => {
    const { store } = createTestStore();
    const res = await runFacturaiAgent({
      store,
      messages: [
        {
          role: "user",
          content: "Facturale a Juan Pérez por consultoría, domicilio Av. Santa Fe 2450",
        },
      ],
    });

    expect(res.draftCreated).toBeUndefined();
    expect(res.reply.toLowerCase()).toContain("monto");
  });

  it("permite anulación parcial por monto sin confundir el monto con el número de factura", async () => {
    const { store } = createTestStore();
    const res = await runFacturaiAgent({
      store,
      messages: [
        {
          role: "user",
          content: "Nota de crédito parcial por 20.000 de la factura 124",
        },
      ],
    });

    expect(res.draftCreated).toBeDefined();
    expect(res.draftCreated?.clase).toBe("nota_credito");
    expect(res.draftCreated?.comprobantesAsociados?.[0]?.nro).toBe(124);
    expect(res.draftCreated?.impTotal).toBe(20000);
  });

  it("resuelve anulación en 2 turnos cuando el usuario responde el número después", async () => {
    const { store } = createTestStore();
    const t1 = await runFacturaiAgent({
      store,
      messages: [{ role: "user", content: "Anulá una factura" }],
    });
    expect(t1.draftCreated).toBeUndefined();
    expect(t1.reply).toContain("número de factura");

    const t2 = await runFacturaiAgent({
      store,
      messages: [
        { role: "user", content: "Anulá una factura" },
        { role: "assistant", content: t1.reply },
        { role: "user", content: "124" },
      ],
    });
    expect(t2.draftCreated).toBeDefined();
    expect(t2.draftCreated?.clase).toBe("nota_credito");
    expect(t2.draftCreated?.comprobantesAsociados?.[0]?.nro).toBe(124);
  });
});
