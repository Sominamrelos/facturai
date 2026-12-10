CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"emisor_id" uuid NOT NULL,
	"comprobante_id" uuid,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clientes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"emisor_id" uuid NOT NULL,
	"nombre" text NOT NULL,
	"doc_tipo" integer NOT NULL,
	"doc_nro" text DEFAULT '0' NOT NULL,
	"condicion_iva_id" integer NOT NULL,
	"email" text,
	"domicilio" text,
	"notas" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comprobante_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"comprobante_id" uuid NOT NULL,
	"orden" integer DEFAULT 0 NOT NULL,
	"descripcion" text NOT NULL,
	"cantidad" double precision NOT NULL,
	"precio_unitario" double precision NOT NULL,
	"alicuota_iva_id" integer DEFAULT 5 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comprobantes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"emisor_id" uuid NOT NULL,
	"cliente_id" uuid,
	"estado" text NOT NULL,
	"clase" text NOT NULL,
	"letra" text NOT NULL,
	"cbte_tipo" integer NOT NULL,
	"pto_vta" integer NOT NULL,
	"cbte_nro" integer,
	"cbte_nro_asignado" integer,
	"concepto" integer NOT NULL,
	"fecha_emision" text NOT NULL,
	"fecha_servicio_desde" text,
	"fecha_servicio_hasta" text,
	"fecha_vto_pago" text,
	"moneda" text DEFAULT 'PES' NOT NULL,
	"cotizacion" double precision DEFAULT 1 NOT NULL,
	"precios_incluyen_iva" boolean DEFAULT true NOT NULL,
	"receptor_nombre" text NOT NULL,
	"receptor_doc_tipo" integer NOT NULL,
	"receptor_doc_nro" text DEFAULT '0' NOT NULL,
	"receptor_condicion_iva_id" integer NOT NULL,
	"receptor_email" text,
	"imp_neto" double precision NOT NULL,
	"imp_iva" double precision NOT NULL,
	"imp_total" double precision NOT NULL,
	"comprobantes_asociados" jsonb,
	"cae" text,
	"cae_fch_vto" text,
	"qr_url" text,
	"motivo" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "emisores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"usuario_id" uuid NOT NULL,
	"cuit" text NOT NULL,
	"razon_social" text NOT NULL,
	"condicion_iva" text NOT NULL,
	"condicion_iva_label" text NOT NULL,
	"pto_vta" integer DEFAULT 1 NOT NULL,
	"categoria_monotributo" text,
	"tope_anual_monotributo" double precision,
	"domicilio" text,
	"inicio_actividades" text,
	"delegacion_ok" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sandbox_secuencias" (
	"emisor_id" uuid NOT NULL,
	"pto_vta" integer NOT NULL,
	"cbte_tipo" integer NOT NULL,
	"ultimo_nro" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "sandbox_secuencias_emisor_id_pto_vta_cbte_tipo_pk" PRIMARY KEY("emisor_id","pto_vta","cbte_tipo")
);
--> statement-breakpoint
CREATE TABLE "sesiones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"usuario_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sesiones_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "usuarios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"nombre" text NOT NULL,
	"password_hash" text NOT NULL,
	"plan" text DEFAULT 'gratis' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usuarios_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_emisor_id_emisores_id_fk" FOREIGN KEY ("emisor_id") REFERENCES "public"."emisores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_comprobante_id_comprobantes_id_fk" FOREIGN KEY ("comprobante_id") REFERENCES "public"."comprobantes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clientes" ADD CONSTRAINT "clientes_emisor_id_emisores_id_fk" FOREIGN KEY ("emisor_id") REFERENCES "public"."emisores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comprobante_items" ADD CONSTRAINT "comprobante_items_comprobante_id_comprobantes_id_fk" FOREIGN KEY ("comprobante_id") REFERENCES "public"."comprobantes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comprobantes" ADD CONSTRAINT "comprobantes_emisor_id_emisores_id_fk" FOREIGN KEY ("emisor_id") REFERENCES "public"."emisores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comprobantes" ADD CONSTRAINT "comprobantes_cliente_id_clientes_id_fk" FOREIGN KEY ("cliente_id") REFERENCES "public"."clientes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emisores" ADD CONSTRAINT "emisores_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_secuencias" ADD CONSTRAINT "sandbox_secuencias_emisor_id_emisores_id_fk" FOREIGN KEY ("emisor_id") REFERENCES "public"."emisores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sesiones" ADD CONSTRAINT "sesiones_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_comprobante_idx" ON "audit_logs" USING btree ("comprobante_id");--> statement-breakpoint
CREATE INDEX "clientes_emisor_idx" ON "clientes" USING btree ("emisor_id");--> statement-breakpoint
CREATE INDEX "clientes_emisor_doc_idx" ON "clientes" USING btree ("emisor_id","doc_nro");--> statement-breakpoint
CREATE INDEX "items_comprobante_idx" ON "comprobante_items" USING btree ("comprobante_id");--> statement-breakpoint
CREATE INDEX "comprobantes_emisor_idx" ON "comprobantes" USING btree ("emisor_id","created_at");--> statement-breakpoint
CREATE INDEX "comprobantes_emisor_nro_idx" ON "comprobantes" USING btree ("emisor_id","pto_vta","cbte_tipo","cbte_nro");--> statement-breakpoint
CREATE INDEX "emisores_usuario_idx" ON "emisores" USING btree ("usuario_id");--> statement-breakpoint
CREATE INDEX "sesiones_usuario_idx" ON "sesiones" USING btree ("usuario_id");