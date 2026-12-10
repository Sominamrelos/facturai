import { AuthError, DEMO_ACCOUNT } from "@facturai/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { attachSessionCookie, getAuthService } from "@/lib/server";

const LoginSchema = z.union([
  z.object({ demo: z.literal(true) }),
  z.object({
    email: z.string().email("Ingresá un email válido."),
    password: z.string().min(1, "Ingresá tu contraseña."),
  }),
]);

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = LoginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Credenciales inválidas." },
        { status: 400 },
      );
    }

    const auth = await getAuthService();
    const issued =
      "demo" in parsed.data
        ? await auth.login(DEMO_ACCOUNT.email, DEMO_ACCOUNT.password)
        : await auth.login(parsed.data.email, parsed.data.password);

    const response = NextResponse.json({
      user: issued.context.user,
      emisor: issued.context.emisor,
    });
    return attachSessionCookie(response, issued.sessionToken, issued.expiresAt, request);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: 401 });
    }
    const message = err instanceof Error ? err.message : "No se pudo iniciar sesión.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
