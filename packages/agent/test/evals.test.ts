import { CBTE_TIPO, CONDICION_IVA_RECEPTOR, DOC_TIPO } from "@facturai/arca";
import { describe, expect, it } from "vitest";
import {
  runFacturaiAgent,
  type AgentStore,
  type ClienteRecord,
  type ComprobanteRecord,
  type EmisorProfile,
} from "../src/index";

function makeEvalStore(condicionIva: EmisorProfile["condicionIva"] = "monotributo"): AgentStore {
  const emisor: EmisorProfile = {
    cuit: "27361234567",
    razonSocial: "Lucía Fernández",
    condicionIva,
    condicionIvaLabel:
      condicionIva === "monotributo" ? "Responsable Monotributo" : "IVA Responsable Inscripto",
    ptoVta: 3,
    categoriaMonotributo: condicionIva === "monotributo" ? "D" : undefined,
    topeAnualMonotributo: condicionIva === "monotributo" ? 20_800_000 : undefined,
  };

  const clientes: ClienteRecord[] = [
    {
      id: "cli-ana",
      nombre: "Ana López",
      docTipo: DOC_TIPO.DNI,
      docNro: "35111222",
      condicionIvaId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
    },
    {
      id: "cli-norte",
      nombre: "Estudio Norte SRL",
      docTipo: DOC_TIPO.CUIT,
      docNro: "30715432109",
      condicionIvaId: CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
    },
  ];

  const comprobantes: ComprobanteRecord[] = [];
  let seq = 1;

  return {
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
      const c: ClienteRecord = { ...input, id: `cli-${seq++}` };
      clientes.push(c);
      return c;
    },
    consultarCuitPadron: async (cuit) => ({
      cuit,
      tipoPersona: "JURIDICA",
      nombreCompleto: "CLIENTE PADRON S.A.",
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
        id: `eval-${seq++}`,
        createdAt: new Date().toISOString(),
        auditLog: [],
      };
      comprobantes.push(rec);
      return rec;
    },
    listarComprobantes: async () => comprobantes,
    buscarComprobantePorNumero: async () => null,
    obtenerComprobante: async (id) => comprobantes.find((c) => c.id === id) ?? null,
    resumenFacturacion: async (periodo) => ({
      periodo,
      cantidadEmitidos: 0,
      cantidadNotasCredito: 0,
      totalFacturadoBruto: 0,
      totalNotasCredito: 0,
      totalNetoPeriodo: 0,
      acumuladoUltimos12Meses: 0,
    }),
  };
}

describe("evaluación de frases argentinas (regresión)", () => {
  it("interpreta '20 lucas' y crea Factura C a Ana López", async () => {
    const res = await runFacturaiAgent({
      store: makeEvalStore("monotributo"),
      messages: [{ role: "user", content: "Facturale a Ana López 20 lucas por clases particulares" }],
    });

    expect(res.draftCreated?.impTotal).toBe(20000);
    expect(res.draftCreated?.letra).toBe("C");
    expect(res.draftCreated?.receptor.nombre).toBe("Ana López");
  });

  it("consulta automáticamente el padrón cuando el usuario pasa un CUIT nuevo", async () => {
    const res = await runFacturaiAgent({
      store: makeEvalStore("responsable_inscripto"),
      messages: [
        {
          role: "user",
          content: "Haceme una factura a 30-71654321-4 por 121.000 por desarrollo web",
        },
      ],
    });

    expect(res.draftCreated?.letra).toBe("A");
    expect(res.draftCreated?.cbteTipo).toBe(CBTE_TIPO.FACTURA_A);
    expect(res.draftCreated?.impNeto).toBe(100000);
    expect(res.draftCreated?.impIVA).toBe(21000);
    expect(res.draftCreated?.impTotal).toBe(121000);
    expect(res.toolEvents.some((e) => e.tool === "consultarCuit")).toBe(true);
  });

  it("permite facturar a Consumidor Final con monto y concepto claros", async () => {
    const res = await runFacturaiAgent({
      store: makeEvalStore("monotributo"),
      messages: [
        { role: "user", content: "Emití factura a Consumidor Final 45.000 por diseño de logo" },
      ],
    });

    expect(res.draftCreated?.receptor.nombre).toBe("Consumidor Final");
    expect(res.draftCreated?.receptor.condicionIvaId).toBe(CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL);
    expect(res.draftCreated?.impTotal).toBe(45000);
  });

  it("rechaza CUIT con dígito verificador incorrecto sin crear borrador", async () => {
    const res = await runFacturaiAgent({
      store: makeEvalStore("monotributo"),
      messages: [{ role: "user", content: "Facturale a 30-71654321-0 50.000 por soporte" }],
    });

    expect(res.draftCreated).toBeUndefined();
    expect(res.reply.toLowerCase()).toContain("dígito verificador");
  });
});
