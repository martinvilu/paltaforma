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

const SPANISH_PASSPHRASE_WORDS = [
  "palta", "mate", "cerro", "rio", "sol", "nube", "trigo", "pampa", "sur", "norte",
  "brisa", "barco", "faro", "piedra", "bosque", "lluvia", "puente", "plaza", "tango", "calma",
  "cedro", "roble", "lago", "cielo", "alba", "ocaso", "valle", "sierra", "costa", "arena",
  "viento", "nieve", "fuego", "tierra", "hoja", "flor", "fruto", "semilla", "vereda", "patio",
  "termo", "libro", "mapa", "clave", "luz", "sombra", "canto", "verso", "ritmo", "pulso",
  "nido", "ala", "sendero", "cumbre", "mar", "ola", "islote", "puerto", "ancla", "vela",
  "campo", "huerta", "olivo", "limon", "nogal", "sauce", "tala", "ceibo", "hornero", "zorzal",
  "condor", "guanaco", "puma", "ciervo", "nutria", "garza", "flamenco", "pinguino", "ballena", "delfin",
  "cordoba", "mendoza", "salta", "patagonia", "litoral", "chaco", "jujuy", "tandil", "bariloche", "ushuaia",
  "espejo", "reloj", "bruma", "estrella", "cometa", "planeta", "orbita", "eco", "onda", "chispa",
];

/**
 * Fase 4 #171: Generates a strong, memorable Spanish passphrase using CSPRNG (`crypto.getRandomValues`).
 */
export function generateSpanishPassphrase(wordCount = 4): string {
  const count = Math.max(3, Math.min(8, wordCount));
  const randomVals = new Uint32Array(count + 2);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(randomVals);
  } else {
    for (let i = 0; i < randomVals.length; i += 1) {
      randomVals[i] = Math.floor(Math.random() * 0xffffffff);
    }
  }
  const picked: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const w = SPANISH_PASSPHRASE_WORDS[randomVals[i] % SPANISH_PASSPHRASE_WORDS.length];
    picked.push(i === 0 ? w[0].toUpperCase() + w.slice(1) : w);
  }
  const num = 10 + (randomVals[count] % 90);
  const sepList = ["-", ".", "_", "#"];
  const sep = sepList[randomVals[count + 1] % sepList.length];
  return `${picked.join(sep)}${sep}${num}!`;
}
