const WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2] as const;

/**
 * Quita guiones, espacios y puntos de un CUIT/CUIL.
 */
export function normalizeCuit(input: string | number): string {
  return String(input).replace(/[^0-9]/g, "");
}

/**
 * Valida un CUIT/CUIL argentino (11 dígitos + dígito verificador Módulo 11).
 */
export function isValidCuit(input: string | number): boolean {
  const digits = normalizeCuit(input);
  if (!/^\d{11}$/.test(digits)) {
    return false;
  }

  let sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += Number(digits[i]) * WEIGHTS[i]!;
  }

  const mod = 11 - (sum % 11);
  const expected = mod === 11 ? 0 : mod === 10 ? 9 : mod;
  return Number(digits[10]) === expected;
}

/**
 * Normaliza y valida un CUIT/CUIL; lanza Error si es inválido.
 */
export function assertValidCuit(input: string | number): string {
  const normalized = normalizeCuit(input);
  if (!isValidCuit(normalized)) {
    throw new Error(`CUIT/CUIL inválido: "${String(input)}"`);
  }
  return normalized;
}

/**
 * Formatea un CUIT de 11 dígitos como XX-XXXXXXXX-X.
 */
export function formatCuit(input: string | number): string {
  const digits = assertValidCuit(input);
  return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;
}
