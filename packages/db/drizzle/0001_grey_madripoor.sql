ALTER TABLE "emisores" ADD COLUMN "whatsapp_phone" text;--> statement-breakpoint
ALTER TABLE "emisores" ADD CONSTRAINT "emisores_whatsapp_phone_unique" UNIQUE("whatsapp_phone");