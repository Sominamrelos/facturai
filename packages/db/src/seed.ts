import {
  buildArcaQrUrl,
  CBTE_TIPO,
  CONCEPTO,
  CONDICION_IVA_RECEPTOR,
  DOC_TIPO,
  MONEDA,
} from "@facturai/arca";
import { eq } from "drizzle-orm";
import { hashPassword } from "./auth";
import type { FacturaiDb } from "./connection";
import {
  auditLogs,
  clientes,
  comprobanteItems,
  comprobantes,
  emisores,
  sandboxSecuencias,
  usuarios,
} from "./schema";

export const DEMO_ACCOUNT = {
  email: "demo@facturai.ar",
  password: "demo1234",
} as const;

/**
 * Crea de forma idempotente la cuenta demo precargada (Lucía Fernández, Monotributo Cat. D)
 * para que cualquier persona que evalúe el proyecto pueda ingresar en un clic.
 */
export async function seedDemoAccount(db: FacturaiDb): Promise<{ emisorId: string }> {
  const existing = await db
    .select({ id: usuarios.id })
    .from(usuarios)
    .where(eq(usuarios.email, DEMO_ACCOUNT.email))
    .limit(1);

  if (existing[0]) {
    const [em] = await db
      .select({ id: emisores.id })
      .from(emisores)
      .where(eq(emisores.usuarioId, existing[0].id))
      .limit(1);
    if (em) return { emisorId: em.id };
  }

  const passwordHash = await hashPassword(DEMO_ACCOUNT.password);
  const [user] = await db
    .insert(usuarios)
    .values({
      email: DEMO_ACCOUNT.email,
      nombre: "Lucía Fernández",
      passwordHash,
      plan: "pro",
    })
    .returning();

  const [emisor] = await db
    .insert(emisores)
    .values({
      usuarioId: user!.id,
      cuit: "27361234567",
      razonSocial: "Lucía Fernández",
      condicionIva: "monotributo",
      condicionIvaLabel: "Responsable Monotributo",
      ptoVta: 3,
      categoriaMonotributo: "D",
      topeAnualMonotributo: 22_934_610,
      domicilio: "Av. Santa Fe 2450, CABA",
      inicioActividades: "01/03/2022",
      whatsappPhone: "5491155550101",
      delegacionOk: true,
    })
    .returning();

  const emisorId = emisor!.id;

  const insertedClients = await db
    .insert(clientes)
    .values([
      {
        emisorId,
        nombre: "Juan Pérez",
        docTipo: DOC_TIPO.CUIT,
        docNro: "20345678914",
        condicionIvaId: CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO,
        email: "juan.perez@estudio.com.ar",
        domicilio: "Thames 1420, CABA",
      },
      {
        emisorId,
        nombre: "Juan Gómez",
        docTipo: DOC_TIPO.CUIT,
        docNro: "20289123459",
        condicionIvaId: CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
        email: "jgomez@nexo.com.ar",
        domicilio: "Bv. Oroño 880, Rosario",
      },
      {
        emisorId,
        nombre: "Estudio Norte SRL",
        docTipo: DOC_TIPO.CUIT,
        docNro: "30715432109",
        condicionIvaId: CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
        email: "administracion@estudionorte.com.ar",
        domicilio: "Av. del Libertador 4980, CABA",
      },
      {
        emisorId,
        nombre: "Sofía Martínez",
        docTipo: DOC_TIPO.DNI,
        docNro: "38452190",
        condicionIvaId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
        email: "sofia.martinez@mail.com",
      },
    ])
    .returning();

  const [juanPerez, juanGomez, estudioNorte] = insertedClients;

  const seedInvoices = [
    {
      nro: 122,
      fecha: "20261118",
      desde: "20261101",
      hasta: "20261115",
      cliente: juanGomez!,
      desc: "Auditoría UX y prototipo interactivo",
      total: 490_000,
      cae: "76450192837412",
      caeVto: "20261128",
    },
    {
      nro: 123,
      fecha: "20261202",
      desde: "20261101",
      hasta: "20261130",
      cliente: juanPerez!,
      desc: "Consultoría técnica de arquitectura – noviembre",
      total: 320_000,
      cae: "76479102837465",
      caeVto: "20261212",
    },
    {
      nro: 124,
      fecha: "20261204",
      desde: "20261101",
      hasta: "20261130",
      cliente: estudioNorte!,
      desc: "Diseño de sistema de componentes – sprint noviembre",
      total: 640_000,
      cae: "76491827364510",
      caeVto: "20261214",
    },
  ];

  for (const inv of seedInvoices) {
    const qrUrl = buildArcaQrUrl({
      fecha: inv.fecha,
      cuitEmisor: "27361234567",
      ptoVta: 3,
      tipoCmp: CBTE_TIPO.FACTURA_C,
      nroCmp: inv.nro,
      importe: inv.total,
      moneda: MONEDA.PESOS,
      cotizacion: 1,
      tipoDocRec: inv.cliente.docTipo,
      nroDocRec: inv.cliente.docNro,
      cae: inv.cae,
    });

    const createdAt = new Date(
      `${inv.fecha.slice(0, 4)}-${inv.fecha.slice(4, 6)}-${inv.fecha.slice(6, 8)}T14:20:00Z`,
    );

    const [cmp] = await db
      .insert(comprobantes)
      .values({
        emisorId,
        clienteId: inv.cliente.id,
        estado: "emitido",
        clase: "factura",
        letra: "C",
        cbteTipo: CBTE_TIPO.FACTURA_C,
        ptoVta: 3,
        cbteNro: inv.nro,
        cbteNroAsignado: inv.nro,
        concepto: CONCEPTO.SERVICIOS,
        fechaEmision: inv.fecha,
        fechaServicioDesde: inv.desde,
        fechaServicioHasta: inv.hasta,
        fechaVtoPago: inv.fecha,
        moneda: MONEDA.PESOS,
        cotizacion: 1,
        preciosIncluyenIva: true,
        receptorNombre: inv.cliente.nombre,
        receptorDocTipo: inv.cliente.docTipo,
        receptorDocNro: inv.cliente.docNro,
        receptorCondicionIvaId: inv.cliente.condicionIvaId,
        receptorEmail: inv.cliente.email,
        impNeto: inv.total,
        impIVA: 0,
        impTotal: inv.total,
        cae: inv.cae,
        caeFchVto: inv.caeVto,
        qrUrl,
        createdAt,
        confirmedAt: createdAt,
      })
      .returning();

    await db.insert(comprobanteItems).values({
      comprobanteId: cmp!.id,
      orden: 0,
      descripcion: inv.desc,
      cantidad: 1,
      precioUnitario: inv.total,
      alicuotaIvaId: 5,
    });

    await db.insert(auditLogs).values({
      emisorId,
      comprobanteId: cmp!.id,
      actor: "usuario",
      action: "confirmado_y_emitido",
      detail: `Nro 0003-${String(inv.nro).padStart(8, "0")} | CAE ${inv.cae}`,
      createdAt,
    });
  }

  await db
    .insert(sandboxSecuencias)
    .values([
      { emisorId, ptoVta: 3, cbteTipo: CBTE_TIPO.FACTURA_C, ultimoNro: 124 },
      { emisorId, ptoVta: 3, cbteTipo: CBTE_TIPO.NOTA_CREDITO_C, ultimoNro: 7 },
    ])
    .onConflictDoNothing();

  return { emisorId };
}
