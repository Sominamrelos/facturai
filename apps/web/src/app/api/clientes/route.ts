import { CONDICION_IVA_RECEPTOR, DOC_TIPO, isValidCuit, normalizeCuit } from "@facturai/arca";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/server";

const CrearClienteSchema = z.object({
  nombre: z.string().min(2, "Ingresá el nombre o razón social."),
  docTipo: z.nativeEnum(DOC_TIPO),
  docNro: z.string().default("0"),
  condicionIvaId: z.nativeEnum(CONDICION_IVA_RECEPTOR),
  email: z.string().email("Email inválido.").optional().or(z.literal("")),
  domicilio: z.string().optional(),
});

export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext(request);
    if (!ctx) {
      return NextResponse.json({ error: "No autenticado." }, { status: 401 });
    }

    const body = await request.json();
    const parsed = CrearClienteSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Datos inválidos." },
        { status: 400 },
      );
    }

    const data = parsed.data;
    const digits = normalizeCuit(data.docNro);
    if (data.docTipo === DOC_TIPO.CUIT && !isValidCuit(digits)) {
      return NextResponse.json(
        { error: "El CUIT ingresado no es válido (verificá el dígito verificador)." },
        { status: 400 },
      );
    }

    const cliente = await ctx.repo.guardarCliente({
      nombre: data.nombre.trim(),
      docTipo: data.docTipo,
      docNro: data.docTipo === DOC_TIPO.SIN_IDENTIFICAR ? "0" : digits,
      condicionIvaId: data.condicionIvaId,
      email: data.email ? data.email.trim() : undefined,
      domicilio: data.domicilio?.trim() || undefined,
    });

    return NextResponse.json({ cliente }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "No se pudo guardar el cliente.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
