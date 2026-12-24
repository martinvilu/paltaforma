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

/// Fase 10 #488: Verifies a local `.palta` package against its sibling `.minisig` signature
/// using a list of trusted `(label, pubkey_b64)` entries. Returns the matching signer label.
pub fn verify_package_minisig(
    pkg_bytes: &[u8],
    signature_str: &str,
    trusted_keys: &[(String, String)],
) -> Option<String> {
    let sig = Signature::decode(signature_str).ok()?;
    for (label, pk_str) in trusted_keys {
        if let Ok(pk) = PublicKey::from_base64(pk_str.trim()) {
            if pk.verify(pkg_bytes, &sig, false).is_ok() {
                return Some(label.clone());
            }
        }
    }
    None
}

#[derive(Debug, Clone, Serialize)]
pub struct AvailableModuleUpdate {
    pub module_id: String,
    pub name: String,
    pub installed_version: String,
    pub available_version: String,
    pub registry_label: String,
    pub download_url: String,
    pub sha256: String,
}

/// Fase 10 #487: Compares installed SemVer module versions against verified signed registries.
pub fn find_registry_updates_for_installed(
    installed: &std::collections::BTreeMap<String, String>,
    registries: &[(String, RegistryIndex)],
) -> Vec<AvailableModuleUpdate> {
    let mut updates = Vec::new();
    for (reg_label, idx) in registries {
        for entry in &idx.modules {
            let Some(cur_str) = installed.get(&entry.module_id) else {
                continue;
            };
            let (Ok(cur_v), Ok(new_v)) = (
                semver::Version::parse(cur_str),
                semver::Version::parse(&entry.version),
            ) else {
                continue;
            };
            if new_v > cur_v {
                updates.push(AvailableModuleUpdate {
                    module_id: entry.module_id.clone(),
                    name: entry.name.clone(),
                    installed_version: cur_str.clone(),
                    available_version: entry.version.clone(),
                    registry_label: reg_label.clone(),
                    download_url: entry.download_url.clone(),
                    sha256: entry.sha256.clone(),
                });
            }
        }
    }
    updates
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
