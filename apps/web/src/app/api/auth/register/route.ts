import { AuthError } from "@facturai/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { attachSessionCookie, getAuthService } from "@/lib/server";

const RegisterSchema = z.object({
  email: z.string().email("Ingresá un email válido."),
  password: z.string().min(6, "La contraseña debe tener al menos 6 caracteres."),
  nombre: z.string().min(2, "Ingresá tu nombre completo."),
  cuit: z.string().min(11, "Ingresá un CUIT de 11 dígitos."),
  razonSocial: z.string().min(2, "Ingresá tu razón social o nombre fiscal."),
  condicionIva: z
    .enum(["monotributo", "responsable_inscripto", "responsable_inscripto_m", "exento"])
    .default("monotributo"),
  ptoVta: z.coerce.number().int().min(1).max(99999).default(1),
  categoriaMonotributo: z.string().max(2).optional(),
  domicilio: z.string().optional(),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = RegisterSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Datos inválidos." },
        { status: 400 },
      );
    }

    const auth = await getAuthService();
    const issued = await auth.register(parsed.data);

    const response = NextResponse.json(
      { user: issued.context.user, emisor: issued.context.emisor },
      { status: 201 },
    );
    return attachSessionCookie(response, issued.sessionToken, issued.expiresAt, request);
  } catch (err) {
    if (err instanceof AuthError) {
      const status = err.code === "EMAIL_EXISTS" ? 409 : 400;
      return NextResponse.json({ error: err.message }, { status });
    }
    const message = err instanceof Error ? err.message : "No se pudo completar el registro.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
