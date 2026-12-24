/**
 * In-memory & optional encrypted session form draft store (QoL #22 + Fase 9 #411, #412).
 *
 * Keeps unsent form drafts across tab switches within the current session
 * without persisting sensitive draft inputs to disk. When Fase 9 #412 is enabled,
 * mirrors drafts encrypted with an ephemeral AES-GCM session key in `sessionStorage`
 * so long forms survive Python Worker restarts.
 */

const drafts = new Map<string, Record<string, unknown>>();
const draftSavedAt = new Map<string, number>();

let encryptedSessionEnabled = false;
let ephemeralAesKeyPromise: Promise<CryptoKey | null> | null = null;
const SESSION_PREFIX = "palta_enc_draft_v1:";

export function setEncryptedSessionDraftsEnabled(enabled: boolean): void {
  encryptedSessionEnabled = Boolean(enabled);
}

export function isEncryptedSessionDraftsEnabled(): boolean {
  return encryptedSessionEnabled;
}

async function getSessionCryptoKey(): Promise<CryptoKey | null> {
  if (!globalThis.crypto?.subtle) return null;
  if (!ephemeralAesKeyPromise) {
    ephemeralAesKeyPromise = globalThis.crypto.subtle
      .generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
      .catch(() => null);
  }
  return ephemeralAesKeyPromise;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function saveEncryptedSessionDraft(
  key: string,
  values: Record<string, unknown>
): Promise<boolean> {
  if (!encryptedSessionEnabled) return false;
  try {
    const store = globalThis.sessionStorage;
    const cryptoKey = await getSessionCryptoKey();
    if (!store || !cryptoKey) return false;
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify(values));
    const cipherBuf = await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      cryptoKey,
      plain
    );
    const payload = JSON.stringify({
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(cipherBuf)),
      savedAt: Date.now(),
    });
    store.setItem(`${SESSION_PREFIX}${key}`, payload);
    return true;
  } catch {
    return false;
  }
}

export async function loadEncryptedSessionDraft(
  key: string
): Promise<Record<string, unknown> | null> {
  if (!encryptedSessionEnabled) return null;
  try {
    const store = globalThis.sessionStorage;
    const cryptoKey = await getSessionCryptoKey();
    if (!store || !cryptoKey) return null;
    const raw = store.getItem(`${SESSION_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { iv?: string; ct?: string; savedAt?: number };
    if (!parsed.iv || !parsed.ct) return null;
    const iv = base64ToBytes(parsed.iv);
    const ct = base64ToBytes(parsed.ct);
    const ivCopy = new Uint8Array(iv.length);
    ivCopy.set(iv);
    const ctCopy = new Uint8Array(ct.length);
    ctCopy.set(ct);
    const plainBuf = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ivCopy },
      cryptoKey,
      ctCopy
    );
    const obj = JSON.parse(new TextDecoder().decode(plainBuf));
    if (obj && typeof obj === "object") {
      drafts.set(key, obj);
      draftSavedAt.set(key, parsed.savedAt ?? Date.now());
      return { ...obj };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveFormDraft(key: string, values: Record<string, unknown>): void {
  const snap = { ...values };
  drafts.set(key, snap);
  draftSavedAt.set(key, Date.now());
  if (encryptedSessionEnabled) {
    void saveEncryptedSessionDraft(key, snap);
  }
}

export function loadFormDraft(key: string): Record<string, unknown> | null {
  const found = drafts.get(key);
  return found ? { ...found } : null;
}

/** Fase 9 #411: Returns the epoch ms when this draft was last saved, or null. */
export function getFormDraftSavedAt(key: string): number | null {
  return draftSavedAt.get(key) ?? null;
}

export function clearFormDraft(key: string): void {
  drafts.delete(key);
  draftSavedAt.delete(key);
  try {
    globalThis.sessionStorage?.removeItem(`${SESSION_PREFIX}${key}`);
  } catch {
    // ignore sessionStorage restrictions
  }
}

export function clearAllFormDrafts(): void {
  drafts.clear();
  draftSavedAt.clear();
  try {
    const store = globalThis.sessionStorage;
    if (store) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        if (k && k.startsWith(SESSION_PREFIX)) keysToRemove.push(k);
      }
      for (const k of keysToRemove) store.removeItem(k);
    }
  } catch {
    // ignore
  }
}
