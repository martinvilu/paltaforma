//! Signed remote `registry.json` verification with `minisign-verify` (Phase 2).

use crate::error::{HostError, HostResult};
use minisign_verify::{PublicKey, Signature};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryModuleEntry {
    pub module_id: String,
    pub name: String,
    pub summary: String,
    pub version: String,
    #[serde(default)]
    pub category: Option<String>,
    pub min_host_version: String,
    pub download_url: String,
    pub sha256: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryIndex {
    pub schema_version: u32,
    pub published_at: String,
    pub modules: Vec<RegistryModuleEntry>,
}

/// Verifies a `registry.json` document against a minisign `.minisig` signature using
/// one or more pinned public keys (supporting seamless key rotation).
pub fn verify_signed_registry(
    registry_bytes: &[u8],
    signature_str: &str,
    pinned_pubkeys: &[&str],
) -> HostResult<RegistryIndex> {
    if pinned_pubkeys.is_empty() {
        return Err(HostError::permission_denied(
            "No hay claves públicas minisign fijadas para verificar el registro.",
        ));
    }
    let sig = Signature::decode(signature_str)
        .map_err(|_| HostError::invalid_params("Firma minisign malformada."))?;

    let mut verified = false;
    for pk_str in pinned_pubkeys {
        if let Ok(pk) = PublicKey::from_base64(pk_str) {
            if pk.verify(registry_bytes, &sig, false).is_ok() {
                verified = true;
                break;
            }
        }
    }

    if !verified {
        return Err(HostError::permission_denied(
            "La firma minisign de registry.json no coincide con ninguna clave confiable.",
        ));
    }

    let index: RegistryIndex = serde_json::from_slice(registry_bytes)
        .map_err(|_| HostError::invalid_params("registry.json firmado contiene JSON inválido."))?;
    Ok(index)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_or_unsigned_registry() {
        let json = br#"{"schema_version":1,"published_at":"2026-12-23T00:00:00Z","modules":[]}"#;
        assert!(verify_signed_registry(
            json,
            "invalid sig",
            &["RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3"]
        )
        .is_err());
        assert!(verify_signed_registry(json, "untrusted comment: x", &[]).is_err());
    }
}
