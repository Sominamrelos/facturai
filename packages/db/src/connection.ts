import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { schema } from "./schema";

export type FacturaiDb =
  | NodePgDatabase<typeof schema>
  | PgliteDatabase<typeof schema>;

export interface DbHandle {
  db: FacturaiDb;
  driver: "postgres" | "pglite";
  close: () => Promise<void>;
}

const BOOTSTRAP_SQL = `
CREATE TABLE IF NOT EXISTS usuarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  nombre text NOT NULL,
  password_hash text NOT NULL,
  plan text NOT NULL DEFAULT 'gratis',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sesiones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sesiones_usuario_idx ON sesiones(usuario_id);

CREATE TABLE IF NOT EXISTS emisores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  cuit text NOT NULL,
  razon_social text NOT NULL,
  condicion_iva text NOT NULL,
  condicion_iva_label text NOT NULL,
  pto_vta integer NOT NULL DEFAULT 1,
  categoria_monotributo text,
  tope_anual_monotributo double precision,
  domicilio text,
  inicio_actividades text,
  whatsapp_phone text UNIQUE,
  webhook_url text,
  webhook_secret text,
  delegacion_ok boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE emisores ADD COLUMN IF NOT EXISTS whatsapp_phone text;
ALTER TABLE emisores ADD COLUMN IF NOT EXISTS webhook_url text;
ALTER TABLE emisores ADD COLUMN IF NOT EXISTS webhook_secret text;
CREATE UNIQUE INDEX IF NOT EXISTS emisores_whatsapp_phone_unique ON emisores(whatsapp_phone) WHERE whatsapp_phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS emisores_usuario_idx ON emisores(usuario_id);

CREATE TABLE IF NOT EXISTS clientes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  emisor_id uuid NOT NULL REFERENCES emisores(id) ON DELETE CASCADE,
  nombre text NOT NULL,
  doc_tipo integer NOT NULL,
  doc_nro text NOT NULL DEFAULT '0',
  condicion_iva_id integer NOT NULL,
  email text,
  domicilio text,
  notas text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clientes_emisor_idx ON clientes(emisor_id);
CREATE INDEX IF NOT EXISTS clientes_emisor_doc_idx ON clientes(emisor_id, doc_nro);

CREATE TABLE IF NOT EXISTS comprobantes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  emisor_id uuid NOT NULL REFERENCES emisores(id) ON DELETE CASCADE,
  cliente_id uuid REFERENCES clientes(id) ON DELETE SET NULL,
  estado text NOT NULL,
  clase text NOT NULL,
  letra text NOT NULL,
  cbte_tipo integer NOT NULL,
  pto_vta integer NOT NULL,
  cbte_nro integer,
  cbte_nro_asignado integer,
  concepto integer NOT NULL,
  fecha_emision text NOT NULL,
  fecha_servicio_desde text,
  fecha_servicio_hasta text,
  fecha_vto_pago text,
  moneda text NOT NULL DEFAULT 'PES',
  cotizacion double precision NOT NULL DEFAULT 1,
  precios_incluyen_iva boolean NOT NULL DEFAULT true,
  condicion_venta text NOT NULL DEFAULT 'Contado',
  receptor_nombre text NOT NULL,
  receptor_doc_tipo integer NOT NULL,
  receptor_doc_nro text NOT NULL DEFAULT '0',
  receptor_condicion_iva_id integer NOT NULL,
  receptor_email text,
  receptor_domicilio text,
  imp_neto double precision NOT NULL,
  imp_tot_conc double precision NOT NULL DEFAULT 0,
  imp_op_ex double precision NOT NULL DEFAULT 0,
  imp_iva double precision NOT NULL,
  imp_trib double precision NOT NULL DEFAULT 0,
  imp_total double precision NOT NULL,
  tributos jsonb,
  comprobantes_asociados jsonb,
  cae text,
  cae_fch_vto text,
  qr_url text,
  motivo text,
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz
);
ALTER TABLE comprobantes ADD COLUMN IF NOT EXISTS condicion_venta text NOT NULL DEFAULT 'Contado';
ALTER TABLE comprobantes ADD COLUMN IF NOT EXISTS receptor_domicilio text;
ALTER TABLE comprobantes ADD COLUMN IF NOT EXISTS imp_tot_conc double precision NOT NULL DEFAULT 0;
ALTER TABLE comprobantes ADD COLUMN IF NOT EXISTS imp_op_ex double precision NOT NULL DEFAULT 0;
ALTER TABLE comprobantes ADD COLUMN IF NOT EXISTS imp_trib double precision NOT NULL DEFAULT 0;
ALTER TABLE comprobantes ADD COLUMN IF NOT EXISTS tributos jsonb;
CREATE INDEX IF NOT EXISTS comprobantes_emisor_idx ON comprobantes(emisor_id, created_at);
CREATE INDEX IF NOT EXISTS comprobantes_emisor_nro_idx ON comprobantes(emisor_id, pto_vta, cbte_tipo, cbte_nro);

CREATE TABLE IF NOT EXISTS comprobante_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  comprobante_id uuid NOT NULL REFERENCES comprobantes(id) ON DELETE CASCADE,
  orden integer NOT NULL DEFAULT 0,
  descripcion text NOT NULL,
  cantidad double precision NOT NULL,
  unidad_medida text NOT NULL DEFAULT 'unidades',
  precio_unitario double precision NOT NULL,
  bonificacion_pct double precision NOT NULL DEFAULT 0,
  alicuota_iva_id integer NOT NULL DEFAULT 5
);
ALTER TABLE comprobante_items ADD COLUMN IF NOT EXISTS unidad_medida text NOT NULL DEFAULT 'unidades';
ALTER TABLE comprobante_items ADD COLUMN IF NOT EXISTS bonificacion_pct double precision NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS items_comprobante_idx ON comprobante_items(comprobante_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  emisor_id uuid NOT NULL REFERENCES emisores(id) ON DELETE CASCADE,
  comprobante_id uuid REFERENCES comprobantes(id) ON DELETE CASCADE,
  actor text NOT NULL,
  action text NOT NULL,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_comprobante_idx ON audit_logs(comprobante_id);

CREATE TABLE IF NOT EXISTS sandbox_secuencias (
  emisor_id uuid NOT NULL REFERENCES emisores(id) ON DELETE CASCADE,
  pto_vta integer NOT NULL,
  cbte_tipo integer NOT NULL,
  ultimo_nro integer NOT NULL DEFAULT 0,
  PRIMARY KEY (emisor_id, pto_vta, cbte_tipo)
);

CREATE TABLE IF NOT EXISTS api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  emisor_id uuid NOT NULL REFERENCES emisores(id) ON DELETE CASCADE,
  nombre text NOT NULL,
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS api_keys_emisor_idx ON api_keys(emisor_id);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  emisor_id uuid NOT NULL REFERENCES emisores(id) ON DELETE CASCADE,
  event text NOT NULL,
  target_url text NOT NULL,
  status_code integer,
  ok boolean NOT NULL DEFAULT false,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_emisor_idx ON webhook_deliveries(emisor_id, created_at);
`;

export async function ensureSchema(db: FacturaiDb): Promise<void> {
  const statements = BOOTSTRAP_SQL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    await db.execute(sql.raw(stmt));
  }
}

export async function pingDb(db: FacturaiDb): Promise<void> {
  await db.execute(sql`SELECT 1`);
}

export interface CreateDbOptions {
  /** URL de conexión PostgreSQL (Neon, Supabase, Docker). Si se omite, usa PGlite local. */
  databaseUrl?: string;
  /** Directorio de datos para PGlite (`memory://` para tests en memoria). */
  pgliteDataDir?: string;
}

/**
 * Crea la conexión Drizzle PostgreSQL.
 * - Con `DATABASE_URL`: conecta a PostgreSQL externo vía `pg`.
 * - Sin `DATABASE_URL`: inicia PostgreSQL embebido (`@electric-sql/pglite`) con el mismo esquema SQL.
 */
export async function createFacturaiDb(options: CreateDbOptions = {}): Promise<DbHandle> {
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;

  if (databaseUrl && databaseUrl.trim().length > 0) {
    const pool = new Pool({ connectionString: databaseUrl });
    const db = drizzlePg(pool, { schema });
    await ensureSchema(db);
    return {
      db,
      driver: "postgres",
      close: () => pool.end(),
    };
  }

  const dataDir = options.pgliteDataDir ?? "memory://";
  if (dataDir !== "memory://") {
    fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  }
  const client = dataDir === "memory://" ? new PGlite() : new PGlite(dataDir);
  await client.waitReady;
  const db = drizzlePglite(client, { schema });
  await ensureSchema(db);

  return {
    db,
    driver: "pglite",
    close: () => client.close(),
  };
}
