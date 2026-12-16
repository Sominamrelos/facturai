"use client";

import { ArrowRight, CheckCircle2, Lock, ShieldCheck, Sparkles } from "lucide-react";
import { useState } from "react";

interface AuthViewProps {
  dbDriver: "postgres" | "pglite";
  onAuthenticated: () => void;
}

export function AuthView({ dbDriver, onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [nombre, setNombre] = useState("");
  const [cuit, setCuit] = useState("");
  const [razonSocial, setRazonSocial] = useState("");
  const [condicionIva, setCondicionIva] = useState<"monotributo" | "responsable_inscripto">(
    "monotributo",
  );
  const [categoriaMonotributo, setCategoriaMonotributo] = useState("D");
  const [ptoVta, setPtoVta] = useState("1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function safeJson(res: Response): Promise<Record<string, unknown>> {
    const ct = res.headers.get("content-type") ?? "";
    if (ct.includes("application/json")) {
      return (await res.json()) as Record<string, unknown>;
    }
    return { error: `El servidor respondió HTTP ${res.status}.` };
  }

  async function submitDemo() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ demo: true }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        setError(String(data.error || "No se pudo ingresar a la cuenta demo."));
        return;
      }
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error de conexión al iniciar sesión.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const payload =
        mode === "login"
          ? { email, password }
          : {
              email,
              password,
              nombre,
              cuit,
              razonSocial: razonSocial || nombre,
              condicionIva,
              ptoVta: Number(ptoVta) || 1,
              categoriaMonotributo:
                condicionIva === "monotributo" ? categoriaMonotributo : undefined,
            };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        setError(String(data.error || "Revisá los datos ingresados."));
        return;
      }
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error de conexión.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-stage">
      <div className="auth-grid">
        <section className="auth-intro">
          <div className="brand-row">
            <div className="brand-mark">FA</div>
            <span className="brand-name">FacturAI</span>
          </div>

          <h1 className="auth-headline">
            Facturación electrónica ARCA en lenguaje natural.
          </h1>
          <p className="auth-copy">
            Escribí a quién facturarle, revisá la vista previa fiscal validada con RG 5616 y
            autorizá el comprobante con un clic. Cada cuenta opera aislada sobre PostgreSQL.
          </p>

          <ul className="auth-points">
            <li>
              <ShieldCheck size={17} />
              <span>
                <strong>Confirmación humana obligatoria:</strong> el agente solo crea borradores;
                nunca emite en ARCA sin tu clic.
              </span>
            </li>
            <li>
              <CheckCircle2 size={17} />
              <span>
                <strong>Cliente SOAP propio y RG 5616:</strong> WSAA, WSFEv1, Padrón A5, QR oficial
                e idempotencia con <code className="mono">FECompConsultar</code>.
              </span>
            </li>
            <li>
              <Lock size={17} />
              <span>
                <strong>Multi-tenant real:</strong> sesiones firmadas <code className="mono">HttpOnly</code>{" "}
                y datos aislados por CUIT emisor ({dbDriver === "postgres" ? "PostgreSQL" : "PostgreSQL local"}).
              </span>
            </li>
          </ul>
        </section>

        <section className="auth-card">
          <div className="auth-tabs" role="tablist">
            <button
              id="auth-tab-login"
              type="button"
              data-active={mode === "login"}
              onClick={() => {
                setMode("login");
                setError(null);
              }}
            >
              Iniciar sesión
            </button>
            <button
              id="auth-tab-register"
              type="button"
              data-active={mode === "register"}
              onClick={() => {
                setMode("register");
                setError(null);
              }}
            >
              Crear cuenta
            </button>
          </div>

          <div className="auth-demo-box">
            <div>
              <strong>¿Querés probarlo en 1 segundo?</strong>
              <p>Ingresá como Lucía Fernández (Monotributo Cat. D) con clientes y facturas precargadas.</p>
            </div>
            <button
              id="demo-login-btn"
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void submitDemo()}
            >
              <Sparkles size={15} />
              Entrar con cuenta demo
            </button>
          </div>

          <div className="auth-divider">
            <span>{mode === "login" ? "o ingresá con tu email" : "o registrá tu propio CUIT"}</span>
          </div>

          <form className="auth-form" onSubmit={handleSubmit}>
            {mode === "register" && (
              <>
                <div className="auth-row-2">
                  <div className="field">
                    <label htmlFor="reg-nombre">Nombre y apellido</label>
                    <input
                      id="reg-nombre"
                      required
                      value={nombre}
                      onChange={(e) => setNombre(e.target.value)}
                      placeholder="Martín Gómez"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="reg-cuit">CUIT (validación Módulo 11)</label>
                    <input
                      id="reg-cuit"
                      required
                      className="mono"
                      value={cuit}
                      onChange={(e) => setCuit(e.target.value)}
                      placeholder="20-34567891-4"
                    />
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="reg-razon">Razón social / Nombre fiscal</label>
                  <input
                    id="reg-razon"
                    required
                    value={razonSocial}
                    onChange={(e) => setRazonSocial(e.target.value)}
                    placeholder="Estudio Gómez o tu nombre completo"
                  />
                </div>

                <div className="auth-row-3">
                  <div className="field">
                    <label htmlFor="reg-iva">Condición IVA</label>
                    <select
                      id="reg-iva"
                      value={condicionIva}
                      onChange={(e) =>
                        setCondicionIva(e.target.value as "monotributo" | "responsable_inscripto")
                      }
                    >
                      <option value="monotributo">Monotributo (C)</option>
                      <option value="responsable_inscripto">Resp. Inscripto (A/B)</option>
                    </select>
                  </div>

                  {condicionIva === "monotributo" && (
                    <div className="field">
                      <label htmlFor="reg-cat">Categoría</label>
                      <select
                        id="reg-cat"
                        value={categoriaMonotributo}
                        onChange={(e) => setCategoriaMonotributo(e.target.value)}
                      >
                        {["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"].map((cat) => (
                          <option key={cat} value={cat}>
                            Cat. {cat}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="field">
                    <label htmlFor="reg-pv">Punto de venta</label>
                    <input
                      id="reg-pv"
                      type="number"
                      min={1}
                      max={99999}
                      className="mono"
                      value={ptoVta}
                      onChange={(e) => setPtoVta(e.target.value)}
                    />
                  </div>
                </div>
              </>
            )}

            <div className="field">
              <label htmlFor="auth-email">Email</label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="tu@email.com"
              />
            </div>

            <div className="field">
              <label htmlFor="auth-password">Contraseña</label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === "register" ? "Mínimo 6 caracteres" : "Tu contraseña"}
              />
            </div>

            {error && <div className="error-text">{error}</div>}

            <button
              id="auth-submit-btn"
              type="submit"
              className="btn btn-confirm"
              disabled={busy}
              style={{ width: "100%", height: 42 }}
            >
              {busy
                ? "Verificando..."
                : mode === "login"
                  ? "Ingresar"
                  : "Crear cuenta y empezar"}
              <ArrowRight size={15} />
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
