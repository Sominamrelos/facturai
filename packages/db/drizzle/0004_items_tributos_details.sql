ALTER TABLE "comprobantes" ADD COLUMN "imp_tot_conc" double precision DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "comprobantes" ADD COLUMN "imp_op_ex" double precision DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "comprobantes" ADD COLUMN "imp_trib" double precision DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "comprobantes" ADD COLUMN "tributos" jsonb;
--> statement-breakpoint
ALTER TABLE "comprobante_items" ADD COLUMN "unidad_medida" text DEFAULT 'unidades' NOT NULL;
--> statement-breakpoint
ALTER TABLE "comprobante_items" ADD COLUMN "bonificacion_pct" double precision DEFAULT 0 NOT NULL;
