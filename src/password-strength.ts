/**
 * Password strength evaluator for encrypted `.appbackup` archives (QoL #46).
 */

export type StrengthLevel = "empty" | "weak" | "fair" | "strong";

export interface PasswordStrength {
  level: StrengthLevel;
  score: number; // 0..4
  label: string;
  hint: string;
}

export function evaluatePasswordStrength(passphrase: string): PasswordStrength {
  if (!passphrase) {
    return {
      level: "empty",
      score: 0,
      label: "Sin cifrar",
      hint: "Dejá el campo vacío si preferís un respaldo ZIP sin cifrar.",
    };
  }
  let score = 0;
  if (passphrase.length >= 8) score += 1;
  if (passphrase.length >= 12) score += 1;
  if (/[a-z]/.test(passphrase) && /[A-Z]/.test(passphrase)) score += 1;
  if (/\d/.test(passphrase) && /[^A-Za-z0-9]/.test(passphrase)) score += 1;

  if (passphrase.length < 4) {
    return {
      level: "weak",
      score: 0,
      label: "Muy corta (mínimo 4 caracteres)",
      hint: "Usá al menos 8 caracteres combinando letras y números.",
    };
  }
  if (score <= 1) {
    return {
      level: "weak",
      score: 1,
      label: "Débil",
      hint: "Sumá mayúsculas, números o símbolos para proteger mejor tus datos.",
    };
  }
  if (score === 2) {
    return {
      level: "fair",
      score: 2,
      label: "Aceptable",
      hint: "Con 12+ caracteres y algún símbolo queda todavía más segura.",
    };
  }
  return {
    level: "strong",
    score: score,
    label: "Fuerte",
    hint: "Guardá esta contraseña en un lugar seguro: sin ella no se puede abrir el respaldo.",
  };
}
