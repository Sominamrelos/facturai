ALTER TABLE "comprobantes" ADD COLUMN "condicion_venta" text DEFAULT 'Contado' NOT NULL;
--> statement-breakpoint
ALTER TABLE "comprobantes" ADD COLUMN "receptor_domicilio" text;
