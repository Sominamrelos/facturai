import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { ComprobanteAsociado, TributoComprobante } from "@facturai/invoicing";

export const usuarios = pgTable("usuarios", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  nombre: text("nombre").notNull(),
  passwordHash: text("password_hash").notNull(),
  plan: text("plan").notNull().default("gratis"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sesiones = pgTable(
  "sesiones",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => usuarios.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sesiones_usuario_idx").on(t.usuarioId)],
);

export const emisores = pgTable(
  "emisores",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => usuarios.id, { onDelete: "cascade" }),
    cuit: text("cuit").notNull(),
    razonSocial: text("razon_social").notNull(),
    condicionIva: text("condicion_iva").notNull(),
    condicionIvaLabel: text("condicion_iva_label").notNull(),
    ptoVta: integer("pto_vta").notNull().default(1),
    categoriaMonotributo: text("categoria_monotributo"),
    topeAnualMonotributo: doublePrecision("tope_anual_monotributo"),
    domicilio: text("domicilio"),
    inicioActividades: text("inicio_actividades"),
    whatsappPhone: text("whatsapp_phone").unique(),
    webhookUrl: text("webhook_url"),
    webhookSecret: text("webhook_secret"),
    delegacionOk: boolean("delegacion_ok").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("emisores_usuario_idx").on(t.usuarioId)],
);

export const clientes = pgTable(
  "clientes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    emisorId: uuid("emisor_id")
      .notNull()
      .references(() => emisores.id, { onDelete: "cascade" }),
    nombre: text("nombre").notNull(),
    docTipo: integer("doc_tipo").notNull(),
    docNro: text("doc_nro").notNull().default("0"),
    condicionIvaId: integer("condicion_iva_id").notNull(),
    email: text("email"),
    domicilio: text("domicilio"),
    notas: text("notas"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("clientes_emisor_idx").on(t.emisorId),
    index("clientes_emisor_doc_idx").on(t.emisorId, t.docNro),
  ],
);

export const comprobantes = pgTable(
  "comprobantes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    emisorId: uuid("emisor_id")
      .notNull()
      .references(() => emisores.id, { onDelete: "cascade" }),
    clienteId: uuid("cliente_id").references(() => clientes.id, { onDelete: "set null" }),
    estado: text("estado").notNull(),
    clase: text("clase").notNull(),
    letra: text("letra").notNull(),
    cbteTipo: integer("cbte_tipo").notNull(),
    ptoVta: integer("pto_vta").notNull(),
    cbteNro: integer("cbte_nro"),
    /** Número correlativo reservado antes de llamar a FECAESolicitar para idempotencia */
    cbteNroAsignado: integer("cbte_nro_asignado"),
    concepto: integer("concepto").notNull(),
    fechaEmision: text("fecha_emision").notNull(),
    fechaServicioDesde: text("fecha_servicio_desde"),
    fechaServicioHasta: text("fecha_servicio_hasta"),
    fechaVtoPago: text("fecha_vto_pago"),
    moneda: text("moneda").notNull().default("PES"),
    cotizacion: doublePrecision("cotizacion").notNull().default(1),
    preciosIncluyenIva: boolean("precios_incluyen_iva").notNull().default(true),
    condicionVenta: text("condicion_venta").notNull().default("Contado"),
    receptorNombre: text("receptor_nombre").notNull(),
    receptorDocTipo: integer("receptor_doc_tipo").notNull(),
    receptorDocNro: text("receptor_doc_nro").notNull().default("0"),
    receptorCondicionIvaId: integer("receptor_condicion_iva_id").notNull(),
    receptorEmail: text("receptor_email"),
    receptorDomicilio: text("receptor_domicilio"),
    impNeto: doublePrecision("imp_neto").notNull(),
    impTotConc: doublePrecision("imp_tot_conc").notNull().default(0),
    impOpEx: doublePrecision("imp_op_ex").notNull().default(0),
    impIVA: doublePrecision("imp_iva").notNull(),
    impTrib: doublePrecision("imp_trib").notNull().default(0),
    impTotal: doublePrecision("imp_total").notNull(),
    tributos: jsonb("tributos").$type<TributoComprobante[] | null>(),
    comprobantesAsociados: jsonb("comprobantes_asociados").$type<ComprobanteAsociado[] | null>(),
    cae: text("cae"),
    caeFchVto: text("cae_fch_vto"),
    qrUrl: text("qr_url"),
    motivo: text("motivo"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  },
  (t) => [
    index("comprobantes_emisor_idx").on(t.emisorId, t.createdAt),
    index("comprobantes_emisor_nro_idx").on(t.emisorId, t.ptoVta, t.cbteTipo, t.cbteNro),
  ],
);

export const comprobanteItems = pgTable(
  "comprobante_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    comprobanteId: uuid("comprobante_id")
      .notNull()
      .references(() => comprobantes.id, { onDelete: "cascade" }),
    orden: integer("orden").notNull().default(0),
    descripcion: text("descripcion").notNull(),
    cantidad: doublePrecision("cantidad").notNull(),
    unidadMedida: text("unidad_medida").notNull().default("unidades"),
    precioUnitario: doublePrecision("precio_unitario").notNull(),
    bonificacionPct: doublePrecision("bonificacion_pct").notNull().default(0),
    alicuotaIvaId: integer("alicuota_iva_id").notNull().default(5),
  },
  (t) => [index("items_comprobante_idx").on(t.comprobanteId)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    emisorId: uuid("emisor_id")
      .notNull()
      .references(() => emisores.id, { onDelete: "cascade" }),
    comprobanteId: uuid("comprobante_id").references(() => comprobantes.id, {
      onDelete: "cascade",
    }),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_comprobante_idx").on(t.comprobanteId)],
);

export const sandboxSecuencias = pgTable(
  "sandbox_secuencias",
  {
    emisorId: uuid("emisor_id")
      .notNull()
      .references(() => emisores.id, { onDelete: "cascade" }),
    ptoVta: integer("pto_vta").notNull(),
    cbteTipo: integer("cbte_tipo").notNull(),
    ultimoNro: integer("ultimo_nro").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.emisorId, t.ptoVta, t.cbteTipo] })],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    emisorId: uuid("emisor_id")
      .notNull()
      .references(() => emisores.id, { onDelete: "cascade" }),
    nombre: text("nombre").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index("api_keys_emisor_idx").on(t.emisorId)],
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    emisorId: uuid("emisor_id")
      .notNull()
      .references(() => emisores.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    targetUrl: text("target_url").notNull(),
    statusCode: integer("status_code"),
    ok: boolean("ok").notNull().default(false),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("webhook_deliveries_emisor_idx").on(t.emisorId, t.createdAt)],
);

export const schema = {
  usuarios,
  sesiones,
  emisores,
  clientes,
  comprobantes,
  comprobanteItems,
  auditLogs,
  sandboxSecuencias,
  apiKeys,
  webhookDeliveries,
};
