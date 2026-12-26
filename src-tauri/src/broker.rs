use crate::config::{AppPaths, PermissionsStore, SqliteMode, DEFAULT_PROFILE_ID};
use crate::error::{CapabilityRequest, CapabilityResponse, HostError, HostResult};
use crate::plugins::exchange::ExchangeLimiter;
use crate::plugins::files::FileHandleStore;
use crate::plugins::host::UiEventSink;
use crate::plugins::net::NetLimiter;
use crate::plugins::{exchange, files, host, net, sidecar, sqlite, typst_pdf, DialogProvider};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

pub const MAX_IPC_JSON_BYTES: usize = 2 * 1024 * 1024; // 2 MB
pub const MAX_BINARY_HEADER_BYTES: usize = 64 * 1024; // 64 KB
pub const MAX_BINARY_BODY_BYTES: usize = 2 * 1024 * 1024 + MAX_BINARY_HEADER_BYTES;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeCapability {
    Sqlite,
    Typst,
    Net,
    Files,
    Host,
    Sidecar,
    Exchange,
}

impl NativeCapability {
    pub fn parse(s: &str) -> HostResult<Self> {
        match s {
            "native.sqlite" => Ok(Self::Sqlite),
            "native.typst" => Ok(Self::Typst),
            "native.net" => Ok(Self::Net),
            "native.files" => Ok(Self::Files),
            "native.host" => Ok(Self::Host),
            "native.sidecar" => Ok(Self::Sidecar),
            "native.exchange" => Ok(Self::Exchange),
            _ => Err(HostError::not_found(format!(
                "Capacidad desconocida: '{s}'."
            ))),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ActiveInstance {
    pub instance_token: String,
    pub ephemeral_prefix: String,
    pub module_id: String,
    pub profile_id: String,
    pub profile_label: String,
    pub safe_mode: bool,
    pub tainted: bool,
    pub version: String,
    pub entry: String,
    pub ui_mode: String,
    pub iframe_entry: Option<String>,
    pub dependencies: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LaunchInfo {
    pub instance_token: String,
    pub ephemeral_prefix: String,
    pub module_id: String,
    pub profile_id: String,
    pub profile_label: String,
    pub safe_mode: bool,
    pub tainted: bool,
    pub version: String,
    pub entry: String,
    pub ui_mode: String,
    pub iframe_entry: Option<String>,
    pub dependencies: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct BinaryCallHeader {
    instance_token: String,
    capability: String,
    method: String,
    #[serde(default)]
    params: Value,
}

struct InFlightRequest {
    instance_token: String,
    token: CancellationToken,
}

pub struct CapabilityBroker {
    pub paths: AppPaths,
    instances: Mutex<HashMap<String, ActiveInstance>>,
    prefixes: Mutex<HashMap<String, String>>, // ephemeral_prefix -> instance_token
    in_flight: Mutex<HashMap<String, InFlightRequest>>, // request_id -> cancel token
    pub file_handles: Arc<FileHandleStore>,
    pub net_limiter: Arc<NetLimiter>,
    pub exchange_limiter: Arc<ExchangeLimiter>,
    pub dialogs: Arc<dyn DialogProvider>,
    pub ui_sink: Arc<dyn UiEventSink>,
    offline_mode: AtomicBool,
}

fn random_token(byte_len: usize) -> String {
    let mut buf = vec![0u8; byte_len];
    rand::thread_rng().fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

fn pack_binary_frame(header: &Value, payload: &[u8]) -> HostResult<Vec<u8>> {
    let hdr_bytes = serde_json::to_vec(header)
        .map_err(|_| HostError::backend("No se pudo serializar cabecera binaria."))?;
    let mut out = Vec::with_capacity(4 + hdr_bytes.len() + payload.len());
    out.extend_from_slice(&(hdr_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&hdr_bytes);
    out.extend_from_slice(payload);
    Ok(out)
}

impl CapabilityBroker {
    pub fn new(
        paths: AppPaths,
        dialogs: Arc<dyn DialogProvider>,
        ui_sink: Arc<dyn UiEventSink>,
    ) -> Self {
        Self {
            paths,
            instances: Mutex::new(HashMap::new()),
            prefixes: Mutex::new(HashMap::new()),
            in_flight: Mutex::new(HashMap::new()),
            file_handles: Arc::new(FileHandleStore::new()),
            net_limiter: Arc::new(NetLimiter::new()),
            exchange_limiter: Arc::new(ExchangeLimiter::new()),
            dialogs,
            ui_sink,
            offline_mode: AtomicBool::new(false),
        }
    }

    pub fn set_offline_mode(&self, offline: bool) {
        self.offline_mode.store(offline, Ordering::SeqCst);
    }

    pub fn is_offline_mode(&self) -> bool {
        self.offline_mode.load(Ordering::SeqCst)
    }

    pub fn list_active_instances(&self) -> Vec<(String, String, String)> {
        let mut items: Vec<(String, String, String)> = self
            .instances
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(|i| {
                (
                    i.module_id.clone(),
                    i.profile_id.clone(),
                    i.profile_label.clone(),
                )
            })
            .collect();
        items.sort();
        items
    }

    pub fn in_flight_count(&self) -> usize {
        self.in_flight
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len()
    }

    /// Launches an installed module instance for `(module_id, profile_id)`, issuing a CSPRNG
    /// 256-bit `instance_token` and a 128-bit `ephemeral_prefix` for `paltaforma-rt` isolation.
    /// Supports concurrent instances across different profiles of the same module (Phase 2).
    pub fn launch_instance(
        &self,
        module_id: &str,
        profile_id: Option<&str>,
        safe_mode: bool,
    ) -> HostResult<LaunchInfo> {
        let store = PermissionsStore::load(&self.paths.permissions_path())?;
        let record = store.modules.get(module_id).ok_or_else(|| {
            HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
        })?;

        let pid = profile_id.unwrap_or(DEFAULT_PROFILE_ID);
        let profile = record.profiles.get(pid).ok_or_else(|| {
            HostError::not_found(format!(
                "El perfil '{pid}' no existe en la aplicación '{module_id}'."
            ))
        })?;

        // Reuse existing active instance for `(module_id, profile_id)` if safe_mode matches;
        // otherwise unload it so the new safe_mode takes effect cleanly.
        let existing_match = self
            .instances
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .find(|i| i.module_id == module_id && i.profile_id == pid)
            .cloned();

        if let Some(existing) = existing_match {
            if existing.safe_mode == safe_mode {
                return Ok(LaunchInfo {
                    instance_token: existing.instance_token,
                    ephemeral_prefix: existing.ephemeral_prefix,
                    module_id: existing.module_id,
                    profile_id: existing.profile_id,
                    profile_label: profile.label.clone(),
                    safe_mode: existing.safe_mode,
                    tainted: existing.tainted,
                    version: existing.version,
                    entry: existing.entry,
                    ui_mode: existing.ui_mode,
                    iframe_entry: existing.iframe_entry,
                    dependencies: existing.dependencies,
                });
            }
            self.unload_instance(&existing.instance_token);
        }

        let instance_token = format!("tok_{}", random_token(32)); // 256-bit CSPRNG
        let ephemeral_prefix = random_token(16); // 128-bit CSPRNG

        let inst = ActiveInstance {
            instance_token: instance_token.clone(),
            ephemeral_prefix: ephemeral_prefix.clone(),
            module_id: record.module_id.clone(),
            profile_id: pid.to_string(),
            profile_label: profile.label.clone(),
            safe_mode,
            tainted: false,
            version: record.version.clone(),
            entry: record.entry.clone(),
            ui_mode: record.ui_mode.clone(),
            iframe_entry: record.iframe_entry.clone(),
            dependencies: record.dependencies.clone(),
        };

        self.instances
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(instance_token.clone(), inst.clone());
        self.prefixes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(ephemeral_prefix.clone(), instance_token.clone());

        Ok(LaunchInfo {
            instance_token,
            ephemeral_prefix,
            module_id: inst.module_id,
            profile_id: inst.profile_id,
            profile_label: inst.profile_label,
            safe_mode: inst.safe_mode,
            tainted: inst.tainted,
            version: inst.version,
            entry: inst.entry,
            ui_mode: inst.ui_mode,
            iframe_entry: inst.iframe_entry,
            dependencies: inst.dependencies,
        })
    }

    /// Sets runtime taint flag on an active instance (e.g. triggered by external `paltaforma://` URI).
    pub fn set_instance_tainted(&self, instance_token: &str, tainted: bool) -> HostResult<()> {
        let mut map = self.instances.lock().unwrap_or_else(|e| e.into_inner());
        let inst = map.get_mut(instance_token).ok_or_else(|| {
            HostError::invalid_params("instance_token desconocido o instancia cerrada.")
        })?;
        inst.tainted = tainted;
        Ok(())
    }

    pub fn resolve_prefix(&self, prefix: &str) -> Option<ActiveInstance> {
        let token = self
            .prefixes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(prefix)?
            .clone();
        self.instances
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&token)
            .cloned()
    }

    pub fn unload_instance(&self, instance_token: &str) {
        let removed = self
            .instances
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(instance_token);
        if let Some(inst) = removed {
            self.prefixes
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&inst.ephemeral_prefix);
            self.file_handles
                .revoke_instance(&inst.module_id, &inst.profile_id);
        }
        let mut inflight = self.in_flight.lock().unwrap_or_else(|e| e.into_inner());
        let to_cancel: Vec<String> = inflight
            .iter()
            .filter(|(_, r)| r.instance_token == instance_token)
            .map(|(k, _)| k.clone())
            .collect();
        for req_id in to_cancel {
            if let Some(r) = inflight.remove(&req_id) {
                r.token.cancel();
            }
        }
    }

    pub fn unload_profile(&self, module_id: &str, profile_id: &str) {
        let tokens: Vec<String> = self
            .instances
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .filter(|i| i.module_id == module_id && i.profile_id == profile_id)
            .map(|i| i.instance_token.clone())
            .collect();
        for tok in tokens {
            self.unload_instance(&tok);
        }
    }

    pub fn revoke_module_handles(&self, module_id: &str) {
        let profile_ids: Vec<String> = PermissionsStore::load(&self.paths.permissions_path())
            .ok()
            .and_then(|s| s.modules.get(module_id).cloned())
            .map(|r| r.profiles.keys().cloned().collect())
            .unwrap_or_else(|| vec![DEFAULT_PROFILE_ID.to_string()]);
        for pid in profile_ids {
            self.file_handles.revoke_instance(module_id, &pid);
        }
    }

    pub fn cancel_request(&self, request_id: &str) -> bool {
        if let Some(req) = self
            .in_flight
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(request_id)
        {
            req.token.cancel();
            true
        } else {
            false
        }
    }

    /// Registers files dropped onto the shell window for an active module instance,
    /// reusing the exact same verification pipeline as `native.files::pick_open` (SPEC.md §6.2).
    pub fn handle_file_drop(
        &self,
        instance_token: &str,
        file_paths: Vec<PathBuf>,
    ) -> HostResult<Vec<Value>> {
        let inst = self
            .instances
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(instance_token)
            .cloned()
            .ok_or_else(|| {
                HostError::invalid_params("instance_token desconocido o instancia cerrada.")
            })?;
        let store = PermissionsStore::load(&self.paths.permissions_path())?;
        let record = store.modules.get(&inst.module_id).ok_or_else(|| {
            HostError::permission_denied("La aplicación fue desinstalada o sus permisos revocados.")
        })?;
        let scope = record.granted_scopes.files.as_ref().ok_or_else(|| {
            HostError::permission_denied("La aplicación no tiene permiso para abrir archivos.")
        })?;

        let mut registered = Vec::with_capacity(file_paths.len());
        for path in file_paths {
            let item = self.file_handles.register_dropped_file(
                &inst.module_id,
                &inst.profile_id,
                path,
                scope,
            )?;
            registered.push(item);
        }
        Ok(registered)
    }

    /// Fase 2 #83: Processes mixed dropped files and returns both accepted handles and per-file rejection reasons.
    pub fn handle_file_drop_detailed(
        &self,
        instance_token: &str,
        file_paths: Vec<PathBuf>,
    ) -> HostResult<Value> {
        let inst = self
            .instances
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(instance_token)
            .cloned()
            .ok_or_else(|| {
                HostError::invalid_params("instance_token desconocido o instancia cerrada.")
            })?;
        let store = PermissionsStore::load(&self.paths.permissions_path())?;
        let record = store.modules.get(&inst.module_id).ok_or_else(|| {
            HostError::permission_denied("La aplicación fue desinstalada o sus permisos revocados.")
        })?;
        let scope = record.granted_scopes.files.as_ref().ok_or_else(|| {
            HostError::permission_denied("La aplicación no tiene permiso para abrir archivos.")
        })?;

        let mut accepted = Vec::new();
        let mut rejected = Vec::new();
        for path in file_paths {
            let display = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("archivo")
                .to_string();
            match self.file_handles.register_dropped_file(
                &inst.module_id,
                &inst.profile_id,
                path,
                scope,
            ) {
                Ok(item) => accepted.push(item),
                Err(err) => rejected.push(json!({
                    "name": display,
                    "reason": err.message,
                })),
            }
        }
        Ok(json!({
            "accepted": accepted,
            "rejected": rejected,
        }))
    }

    /// Native binary IPC channel (`[uint32 LE header_len][JSON][raw bytes]`) avoiding base64 overhead
    /// for high-throughput `native.files` binary transfers (SPEC.md §3.4).
    pub async fn handle_binary_call(&self, body: Vec<u8>) -> HostResult<Vec<u8>> {
        if body.len() < 4 || body.len() > MAX_BINARY_BODY_BYTES {
            return Err(HostError::quota_exceeded(
                "Trama binaria IPC inválida o fuera de límites.",
            ));
        }
        let header_len = u32::from_le_bytes([body[0], body[1], body[2], body[3]]) as usize;
        if header_len == 0 || header_len > MAX_BINARY_HEADER_BYTES || 4 + header_len > body.len() {
            return Err(HostError::invalid_params(
                "Longitud de cabecera binaria IPC inválida.",
            ));
        }
        let header: BinaryCallHeader = serde_json::from_slice(&body[4..4 + header_len])
            .map_err(|_| HostError::invalid_params("Cabecera JSON binaria IPC inválida."))?;
        let payload = body[4 + header_len..].to_vec();

        let inst = self
            .instances
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&header.instance_token)
            .cloned()
            .ok_or_else(|| {
                HostError::invalid_params("instance_token desconocido o instancia cerrada.")
            })?;

        let store = PermissionsStore::load(&self.paths.permissions_path())?;
        let record = store.modules.get(&inst.module_id).ok_or_else(|| {
            HostError::permission_denied("La aplicación fue desinstalada o sus permisos revocados.")
        })?;
        if record.granted_scopes.files.is_none() {
            return Err(HostError::permission_denied(
                "El módulo no tiene permisos [permissions.files].",
            ));
        }

        if header.capability != "native.files" {
            return Err(HostError::not_found(
                "El canal binario solo soporta native.files (read_bytes / write_bytes).",
            ));
        }

        let handles = self.file_handles.clone();
        let module_id = inst.module_id;
        let profile_id = inst.profile_id;

        tokio::task::spawn_blocking(move || match header.method.as_str() {
            "read_bytes" => {
                let fh = header.params["file_handle"]
                    .as_str()
                    .ok_or_else(|| HostError::invalid_params("Falta file_handle."))?;
                let offset = header.params["offset"].as_u64().unwrap_or(0);
                let length = header.params["length"]
                    .as_u64()
                    .map(|v| v as usize)
                    .unwrap_or(files::MAX_READ_BYTES_CHUNK);
                let (bytes, next_offset, eof) =
                    handles.read_bytes_raw(&module_id, &profile_id, fh, offset, length)?;
                pack_binary_frame(
                    &json!({
                        "ok": true,
                        "bytes_read": bytes.len(),
                        "next_offset": next_offset,
                        "eof": eof,
                    }),
                    &bytes,
                )
            }
            "write_bytes" => {
                let wh = header.params["write_handle"]
                    .as_str()
                    .ok_or_else(|| HostError::invalid_params("Falta write_handle."))?;
                let offset = header.params["offset"].as_u64();
                let (total, _) =
                    handles.write_to_handle(&module_id, &profile_id, wh, offset, &payload)?;
                pack_binary_frame(
                    &json!({
                        "ok": true,
                        "written_bytes": payload.len(),
                        "total_bytes": total,
                    }),
                    &[],
                )
            }
            other => Err(HostError::not_found(format!(
                "Método binario no soportado: '{other}'."
            ))),
        })
        .await
        .map_err(|_| HostError::backend("Error en hilo de canal binario."))?
    }

    pub async fn handle_call(&self, req: CapabilityRequest) -> CapabilityResponse {
        let req_id = req.request_id.clone();
        match self.dispatch_inner(req).await {
            Ok(data) => CapabilityResponse::ok(req_id, data),
            Err(err) => CapabilityResponse::err(req_id, err),
        }
    }

    async fn dispatch_inner(&self, req: CapabilityRequest) -> HostResult<Value> {
        let payload_size = serde_json::to_vec(&req.params)
            .map(|b| b.len())
            .unwrap_or(0);
        if payload_size > MAX_IPC_JSON_BYTES {
            return Err(HostError::quota_exceeded(
                "El payload JSON de capability_call supera el límite de 2 MB.",
            ));
        }

        // Resolve (module_id, profile_id) strictly server-side from CSPRNG instance_token
        let inst = self
            .instances
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&req.instance_token)
            .cloned()
            .ok_or_else(|| {
                HostError::invalid_params("instance_token desconocido o instancia cerrada.")
            })?;

        // Re-read current GrantedScopes on every call for immediate revocation (SPEC.md §3.5)
        let store = PermissionsStore::load(&self.paths.permissions_path())?;
        let record = store.modules.get(&inst.module_id).ok_or_else(|| {
            HostError::permission_denied("La aplicación fue desinstalada o sus permisos revocados.")
        })?;
        let mut scopes = record.granted_scopes.clone();

        // Fase 4 #175 & #190: Per-profile archived (read-only) and always-offline flags
        let profile_meta = record.profiles.get(&inst.profile_id);
        let profile_archived = profile_meta.is_some_and(|p| p.archived);
        let profile_offline = profile_meta.is_some_and(|p| p.always_offline);
        let effective_safe_mode = inst.safe_mode || profile_archived;

        // Safe mode or archived profile forces read-only SQLite across all aliases (SPEC.md §9.2 & #175)
        if effective_safe_mode {
            for s in scopes.sqlite.values_mut() {
                s.mode = SqliteMode::ReadOnly;
            }
        }

        let cap = NativeCapability::parse(&req.capability)?;

        if profile_archived
            && matches!(cap, NativeCapability::Files)
            && matches!(
                req.method.as_str(),
                "pick_save"
                    | "write_text"
                    | "write_bytes"
                    | "commit_save"
                    | "private_put"
                    | "private_delete"
                    | "copy_to_profile_asset"
                    | "folder_write_text"
            )
        {
            return Err(HostError::permission_denied(
                "Este perfil está archivado en modo solo lectura. Desarchivalo en «Gestionar perfiles» para modificar datos.",
            ));
        }

        // Runtime taint enforcement for external `paltaforma://` deep-link calls (SPEC.md Apéndice A — Fase 3)
        if inst.tainted {
            let blocked_by_taint = match cap {
                NativeCapability::Sidecar => true,
                NativeCapability::Files => matches!(
                    req.method.as_str(),
                    "pick_save"
                        | "write_text"
                        | "write_bytes"
                        | "commit_save"
                        | "folder_write_text"
                        | "private_delete"
                ),
                NativeCapability::Net => {
                    let m = req
                        .params
                        .get("method")
                        .and_then(|v| v.as_str())
                        .unwrap_or("GET")
                        .to_ascii_uppercase();
                    req.method == "download_and_save" || !matches!(m.as_str(), "GET" | "HEAD")
                }
                _ => false,
            };
            if blocked_by_taint {
                return Err(HostError::permission_denied(
                    "Acción bloqueada por tainting: esta sesión fue disparada desde un enlace externo paltaforma:// y requiere confirmación del usuario.",
                )
                .with_details(json!({ "tainted": true })));
            }
        }

        let cancel = CancellationToken::new();
        self.in_flight
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                req.request_id.clone(),
                InFlightRequest {
                    instance_token: req.instance_token.clone(),
                    token: cancel.clone(),
                },
            );

        let result = match cap {
            NativeCapability::Sqlite => {
                sqlite::dispatch(
                    self.paths.clone(),
                    inst.module_id,
                    inst.profile_id,
                    scopes.sqlite,
                    &req.method,
                    req.params,
                    cancel,
                    self.dialogs.clone(),
                    self.ui_sink.clone(),
                )
                .await
            }
            NativeCapability::Typst => {
                typst_pdf::dispatch(
                    self.paths.clone(),
                    inst.module_id,
                    inst.profile_id,
                    scopes.typst,
                    scopes.sqlite,
                    &req.method,
                    req.params,
                    cancel,
                    self.dialogs.clone(),
                    self.ui_sink.clone(),
                )
                .await
            }
            NativeCapability::Net => {
                // Fase 5 #239: Also honor per-application offline block in GlobalSettings.offline_modules
                let app_offline =
                    crate::config::GlobalSettings::load_or_default(&self.paths.settings_path())
                        .offline_modules
                        .contains(&inst.module_id);
                net::dispatch(
                    self.paths.clone(),
                    inst.module_id,
                    inst.profile_id,
                    scopes.net,
                    effective_safe_mode,
                    self.is_offline_mode() || profile_offline || app_offline,
                    self.net_limiter.clone(),
                    self.dialogs.clone(),
                    self.ui_sink.clone(),
                    &req.method,
                    req.params,
                    cancel,
                )
                .await
            }
            NativeCapability::Files => {
                files::dispatch(
                    self.paths.clone(),
                    inst.module_id,
                    inst.profile_id,
                    scopes.files,
                    scopes.folders,
                    self.file_handles.clone(),
                    self.dialogs.clone(),
                    self.ui_sink.clone(),
                    &req.method,
                    req.params,
                )
                .await
            }
            NativeCapability::Host => {
                host::dispatch(
                    self.paths.clone(),
                    inst.module_id,
                    inst.profile_id,
                    self.ui_sink.clone(),
                    &req.method,
                    req.params,
                )
                .await
            }
            NativeCapability::Sidecar => {
                sidecar::dispatch(
                    self.paths.clone(),
                    scopes.sidecar,
                    &req.method,
                    req.params,
                    cancel,
                )
                .await
            }
            NativeCapability::Exchange => {
                exchange::dispatch(
                    self.paths.clone(),
                    inst.module_id,
                    inst.profile_id,
                    scopes.exchange,
                    self.exchange_limiter.clone(),
                    &req.method,
                    req.params,
                    cancel,
                )
                .await
            }
        };

        self.in_flight
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&req.request_id);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{
        create_profile, default_profiles_map, FilesScope, GrantedScopes, InstalledModuleRecord,
        SqliteMode, SqliteScope,
    };
    use crate::plugins::host::NoopUiSink;
    use std::collections::BTreeMap;
    use tempfile::tempdir;

    struct NoopDialogs;
    impl DialogProvider for NoopDialogs {
        fn pick_open(
            &self,
            _: Option<&str>,
            _: &[String],
            _: bool,
        ) -> HostResult<Option<Vec<PathBuf>>> {
            Ok(None)
        }
        fn pick_save(&self, _: Option<&str>, _: &str, _: &[String]) -> HostResult<Option<PathBuf>> {
            Ok(None)
        }
    }

    #[tokio::test]
    async fn enforces_instance_token_concurrent_profiles_safe_mode_and_binary_ipc() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let mut sqlite = BTreeMap::new();
        sqlite.insert(
            "principal".into(),
            SqliteScope {
                mode: SqliteMode::ReadWrite,
                max_size_mb: 10,
            },
        );
        let mut store = PermissionsStore::default();
        store.modules.insert(
            "org.test.app".into(),
            InstalledModuleRecord {
                module_id: "org.test.app".into(),
                name: "Test".into(),
                summary: "Test".into(),
                category: None,
                keywords: vec![],
                version: "1.0.0".into(),
                entry: "main.py".into(),
                ui_mode: "declarative".into(),
                iframe_entry: None,
                icon: None,
                dependencies: vec![],
                supports_profiles: true,
                profiles: default_profiles_map(),
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: GrantedScopes {
                    sqlite,
                    files: Some(FilesScope {
                        read_extensions: vec![".txt".into()],
                        write_extensions: vec![".txt".into()],
                        max_file_size_mb: 5,
                        private_storage_mb: 5,
                    }),
                    ..Default::default()
                },
                exchange_feeds: Default::default(),
            },
        );
        store.save(&paths.permissions_path()).unwrap();

        // Create second profile
        create_profile(&paths, "org.test.app", "trabajo", "Estudio").unwrap();

        let broker =
            CapabilityBroker::new(paths.clone(), Arc::new(NoopDialogs), Arc::new(NoopUiSink));

        // Forged token rejected
        let forged = broker
            .handle_call(CapabilityRequest {
                request_id: "r1".into(),
                instance_token: "tok_forged".into(),
                capability: "native.host".into(),
                method: "app_profile_name".into(),
                params: json!({}),
            })
            .await;
        assert!(!forged.ok);
        assert_eq!(forged.error.unwrap().code, crate::error::E_INVALID_PARAMS);

        // Concurrent launch of default + trabajo profiles
        let launch_default = broker.launch_instance("org.test.app", None, false).unwrap();
        let launch_work = broker
            .launch_instance("org.test.app", Some("trabajo"), false)
            .unwrap();
        assert_ne!(launch_default.instance_token, launch_work.instance_token);

        let ok_work = broker
            .handle_call(CapabilityRequest {
                request_id: "r2".into(),
                instance_token: launch_work.instance_token.clone(),
                capability: "native.host".into(),
                method: "app_profile_name".into(),
                params: json!({}),
            })
            .await;
        assert!(ok_work.ok);
        assert_eq!(ok_work.data.unwrap()["label"], "Estudio");

        // Drag & Drop registration + native binary IPC read_bytes roundtrip
        let sample_file = dir.path().join("dropped.txt");
        std::fs::write(&sample_file, b"hola binario").unwrap();
        let dropped = broker
            .handle_file_drop(&launch_default.instance_token, vec![sample_file])
            .unwrap();
        let fh = dropped[0]["file_handle"].as_str().unwrap();

        let req_frame = pack_binary_frame(
            &json!({
                "instance_token": launch_default.instance_token,
                "capability": "native.files",
                "method": "read_bytes",
                "params": { "file_handle": fh, "offset": 0, "length": 100 }
            }),
            &[],
        )
        .unwrap();
        let resp_frame = broker.handle_binary_call(req_frame).await.unwrap();
        let hdr_len = u32::from_le_bytes(resp_frame[0..4].try_into().unwrap()) as usize;
        let resp_hdr: Value = serde_json::from_slice(&resp_frame[4..4 + hdr_len]).unwrap();
        let raw_bytes = &resp_frame[4 + hdr_len..];
        assert_eq!(resp_hdr["ok"], true);
        assert_eq!(raw_bytes, b"hola binario");

        // Safe mode blocks sqlite.execute
        let launch_safe = broker
            .launch_instance("org.test.app", Some("trabajo"), true)
            .unwrap();
        let blocked_write = broker
            .handle_call(CapabilityRequest {
                request_id: "r_safe".into(),
                instance_token: launch_safe.instance_token.clone(),
                capability: "native.sqlite".into(),
                method: "execute".into(),
                params: json!({"db": "principal", "sql": "CREATE TABLE x (id INT)"}),
            })
            .await;
        assert!(!blocked_write.ok);
        assert_eq!(
            blocked_write.error.unwrap().code,
            crate::error::E_PERMISSION_DENIED
        );

        // Revoke SQLite permission on disk -> immediate denial
        let mut store2 = PermissionsStore::load(&paths.permissions_path()).unwrap();
        store2
            .modules
            .get_mut("org.test.app")
            .unwrap()
            .granted_scopes
            .sqlite
            .clear();
        store2.save(&paths.permissions_path()).unwrap();

        let denied = broker
            .handle_call(CapabilityRequest {
                request_id: "r3".into(),
                instance_token: launch_default.instance_token.clone(),
                capability: "native.sqlite".into(),
                method: "query".into(),
                params: json!({"db": "principal", "sql": "SELECT 1"}),
            })
            .await;
        assert!(!denied.ok);
        assert_eq!(
            denied.error.unwrap().code,
            crate::error::E_PERMISSION_DENIED
        );

        // Runtime tainting from paltaforma:// blocks sidecar & write ops until cleared
        broker
            .set_instance_tainted(&launch_default.instance_token, true)
            .unwrap();
        let tainted_err = broker
            .handle_call(CapabilityRequest {
                request_id: "r_taint".into(),
                instance_token: launch_default.instance_token.clone(),
                capability: "native.sidecar".into(),
                method: "call".into(),
                params: json!({"sidecar": "x", "method": "run"}),
            })
            .await;
        assert!(!tainted_err.ok);
        assert_eq!(
            tainted_err
                .error
                .as_ref()
                .unwrap()
                .details
                .as_ref()
                .unwrap()["tainted"],
            true
        );
        broker
            .set_instance_tainted(&launch_default.instance_token, false)
            .unwrap();

        broker.unload_instance(&launch_default.instance_token);
        assert!(broker
            .resolve_prefix(&launch_default.ephemeral_prefix)
            .is_none());
    }

    #[tokio::test]
    async fn dispatches_native_exchange_through_capability_broker() {
        use crate::config::{ExchangeFeedMode, ExchangeFeedSpec, ExchangeScope};
        use crate::plugins::exchange::ExchangeLinksStore;

        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let mut src_sqlite = BTreeMap::new();
        src_sqlite.insert(
            "principal".into(),
            SqliteScope {
                mode: SqliteMode::ReadWrite,
                max_size_mb: 10,
            },
        );
        let mut src_feeds = BTreeMap::new();
        src_feeds.insert(
            "gastos".into(),
            ExchangeFeedSpec {
                schema: "palta.transaction/v1".into(),
                mode: ExchangeFeedMode::SqliteView,
                db: Some("principal".into()),
                view: Some("v_gastos".into()),
                columns: vec![
                    "id".into(),
                    "date".into(),
                    "concept".into(),
                    "amount".into(),
                    "currency".into(),
                ],
                filterable_fields: vec!["currency".into()],
                searchable_fields: vec!["concept".into()],
                max_rows: 100,
                description: None,
            },
        );

        let mut store = PermissionsStore::default();
        store.modules.insert(
            "org.test.gastos".into(),
            InstalledModuleRecord {
                module_id: "org.test.gastos".into(),
                name: "Gastos".into(),
                summary: "Gastos".into(),
                category: None,
                keywords: vec![],
                version: "1.0.0".into(),
                entry: "main.py".into(),
                ui_mode: "declarative".into(),
                iframe_entry: None,
                icon: None,
                dependencies: vec![],
                supports_profiles: true,
                profiles: default_profiles_map(),
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: GrantedScopes {
                    sqlite: src_sqlite,
                    ..Default::default()
                },
                exchange_feeds: src_feeds,
            },
        );
        store.modules.insert(
            "org.test.tablero".into(),
            InstalledModuleRecord {
                module_id: "org.test.tablero".into(),
                name: "Tablero".into(),
                summary: "Tablero".into(),
                category: None,
                keywords: vec![],
                version: "1.0.0".into(),
                entry: "main.py".into(),
                ui_mode: "declarative".into(),
                iframe_entry: None,
                icon: None,
                dependencies: vec![],
                supports_profiles: true,
                profiles: default_profiles_map(),
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: GrantedScopes {
                    exchange: Some(ExchangeScope {
                        consumes: vec!["palta.transaction/v1".into()],
                        max_links: 3,
                    }),
                    ..Default::default()
                },
                exchange_feeds: BTreeMap::new(),
            },
        );
        store.save(&paths.permissions_path()).unwrap();

        let db_path = paths
            .profile_db_dir("org.test.gastos", DEFAULT_PROFILE_ID)
            .join("principal.db");
        std::fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE movimientos (id INT, date TEXT, concept TEXT, amount REAL, currency TEXT);
             INSERT INTO movimientos VALUES (1, '2026-12-23', 'Internet', 42000.0, 'ARS');
             CREATE VIEW v_gastos AS SELECT id, date, concept, amount, currency FROM movimientos;",
        )
        .unwrap();

        let link = ExchangeLinksStore::create_link(
            &paths,
            "org.test.gastos",
            DEFAULT_PROFILE_ID,
            "gastos",
            "org.test.tablero",
            DEFAULT_PROFILE_ID,
            false,
        )
        .unwrap();

        let broker =
            CapabilityBroker::new(paths.clone(), Arc::new(NoopDialogs), Arc::new(NoopUiSink));
        // Only consumer is launched (provider worker is NEVER launched!)
        let launch = broker
            .launch_instance("org.test.tablero", None, false)
            .unwrap();

        let resp = broker
            .handle_call(CapabilityRequest {
                request_id: "req_ex_1".into(),
                instance_token: launch.instance_token.clone(),
                capability: "native.exchange".into(),
                method: "query_feed".into(),
                params: json!({
                    "link_id": link.link_id,
                    "filters": [{ "field": "currency", "op": "eq", "value": "ARS" }]
                }),
            })
            .await;
        assert!(resp.ok, "unexpected error: {:?}", resp.error);
        let data = resp.data.unwrap();
        assert_eq!(data["total_returned"], 1);
        assert_eq!(data["rows"][0][2], "Internet");
    }

    #[tokio::test]
    async fn fase4_enforces_archived_profile_readonly_and_per_profile_offline() {
        use crate::config::{set_profile_archived, set_profile_offline, NetScope};

        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let mut sqlite = BTreeMap::new();
        sqlite.insert(
            "principal".into(),
            SqliteScope {
                mode: SqliteMode::ReadWrite,
                max_size_mb: 10,
            },
        );
        let mut store = PermissionsStore::default();
        store.modules.insert(
            "org.test.arch".into(),
            InstalledModuleRecord {
                module_id: "org.test.arch".into(),
                name: "ArchTest".into(),
                summary: "Test".into(),
                category: None,
                keywords: vec![],
                version: "1.0.0".into(),
                entry: "main.py".into(),
                ui_mode: "declarative".into(),
                iframe_entry: None,
                icon: None,
                dependencies: vec![],
                supports_profiles: true,
                profiles: default_profiles_map(),
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: GrantedScopes {
                    sqlite,
                    files: Some(FilesScope {
                        read_extensions: vec![".txt".into()],
                        write_extensions: vec![".txt".into()],
                        max_file_size_mb: 5,
                        private_storage_mb: 5,
                    }),
                    net: Some(NetScope {
                        allowed_hosts: vec!["api.ejemplo.org".into()],
                        allowed_methods: vec!["GET".into()],
                        allow_user_urls: false,
                        allow_cache: false,
                        auth_profiles: BTreeMap::new(),
                        approved_user_hosts: vec![],
                        allowed_local_hosts: vec![],
                        allow_local_http: false,
                    }),
                    ..Default::default()
                },
                exchange_feeds: Default::default(),
            },
        );
        store.save(&paths.permissions_path()).unwrap();

        set_profile_archived(&paths, "org.test.arch", "default", true).unwrap();
        set_profile_offline(&paths, "org.test.arch", "default", true).unwrap();

        let broker =
            CapabilityBroker::new(paths.clone(), Arc::new(NoopDialogs), Arc::new(NoopUiSink));
        let launch = broker
            .launch_instance("org.test.arch", None, false)
            .unwrap();

        // #175: Archived profile rejects sqlite.execute and files.private_put
        let w_db = broker
            .handle_call(CapabilityRequest {
                request_id: "arch_db".into(),
                instance_token: launch.instance_token.clone(),
                capability: "native.sqlite".into(),
                method: "execute".into(),
                params: json!({"db": "principal", "sql": "CREATE TABLE x (id INT)"}),
            })
            .await;
        assert!(!w_db.ok);
        assert_eq!(w_db.error.unwrap().code, crate::error::E_PERMISSION_DENIED);

        let w_file = broker
            .handle_call(CapabilityRequest {
                request_id: "arch_file".into(),
                instance_token: launch.instance_token.clone(),
                capability: "native.files".into(),
                method: "private_put".into(),
                params: json!({"key": "a.txt", "data": "hola"}),
            })
            .await;
        assert!(!w_file.ok);
        assert_eq!(
            w_file.error.unwrap().code,
            crate::error::E_PERMISSION_DENIED
        );

        // #190: Per-profile always_offline rejects native.net even when global offline is false
        assert!(!broker.is_offline_mode());
        let net_call = broker
            .handle_call(CapabilityRequest {
                request_id: "prof_off".into(),
                instance_token: launch.instance_token.clone(),
                capability: "native.net".into(),
                method: "request".into(),
                params: json!({"method": "GET", "url": "https://api.ejemplo.org/ping"}),
            })
            .await;
        assert!(!net_call.ok);
        assert_eq!(net_call.error.unwrap().code, crate::error::E_OFFLINE);

        // Fase 5 #239: Per-application offline block in GlobalSettings.offline_modules
        set_profile_offline(&paths, "org.test.arch", "default", false).unwrap();
        let mut gs = crate::config::GlobalSettings::load_or_default(&paths.settings_path());
        gs.offline_modules.push("org.test.arch".into());
        gs.save(&paths.settings_path()).unwrap();
        let net_app_off = broker
            .handle_call(CapabilityRequest {
                request_id: "app_off".into(),
                instance_token: launch.instance_token.clone(),
                capability: "native.net".into(),
                method: "request".into(),
                params: json!({"method": "GET", "url": "https://api.ejemplo.org/ping"}),
            })
            .await;
        assert!(!net_app_off.ok);
        assert_eq!(net_app_off.error.unwrap().code, crate::error::E_OFFLINE);
    }

    #[tokio::test]
    async fn covers_capability_parse_binary_errors_drop_detailed_taint_net_and_lifecycle() {
        use crate::config::NetScope;

        assert_eq!(
            NativeCapability::parse("native.sqlite").unwrap(),
            NativeCapability::Sqlite
        );
        assert_eq!(
            NativeCapability::parse("native.typst").unwrap(),
            NativeCapability::Typst
        );
        assert_eq!(
            NativeCapability::parse("native.net").unwrap(),
            NativeCapability::Net
        );
        assert_eq!(
            NativeCapability::parse("native.files").unwrap(),
            NativeCapability::Files
        );
        assert_eq!(
            NativeCapability::parse("native.host").unwrap(),
            NativeCapability::Host
        );
        assert_eq!(
            NativeCapability::parse("native.sidecar").unwrap(),
            NativeCapability::Sidecar
        );
        assert_eq!(
            NativeCapability::parse("native.exchange").unwrap(),
            NativeCapability::Exchange
        );
        assert_eq!(
            NativeCapability::parse("native.unknown").unwrap_err().code,
            crate::error::E_NOT_FOUND
        );

        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let mut store = PermissionsStore::default();
        store.modules.insert(
            "org.test.broker".into(),
            InstalledModuleRecord {
                module_id: "org.test.broker".into(),
                name: "BrokerTest".into(),
                summary: "Test".into(),
                category: None,
                keywords: vec![],
                version: "1.0.0".into(),
                entry: "main.py".into(),
                ui_mode: "declarative".into(),
                iframe_entry: None,
                icon: None,
                dependencies: vec![],
                supports_profiles: true,
                profiles: default_profiles_map(),
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: GrantedScopes {
                    files: Some(FilesScope {
                        read_extensions: vec![".txt".into()],
                        write_extensions: vec![".txt".into()],
                        max_file_size_mb: 1,
                        private_storage_mb: 5,
                    }),
                    net: Some(NetScope {
                        allowed_hosts: vec!["api.ejemplo.org".into()],
                        allowed_methods: vec!["GET".into(), "POST".into()],
                        allow_user_urls: false,
                        allow_cache: false,
                        auth_profiles: BTreeMap::new(),
                        approved_user_hosts: vec![],
                        allowed_local_hosts: vec![],
                        allow_local_http: false,
                    }),
                    ..Default::default()
                },
                exchange_feeds: Default::default(),
            },
        );
        store.save(&paths.permissions_path()).unwrap();

        let broker =
            CapabilityBroker::new(paths.clone(), Arc::new(NoopDialogs), Arc::new(NoopUiSink));

        // Unknown module & profile fail cleanly
        assert_eq!(
            broker
                .launch_instance("org.missing.app", None, false)
                .unwrap_err()
                .code,
            crate::error::E_NOT_FOUND
        );
        assert_eq!(
            broker
                .launch_instance("org.test.broker", Some("inexistente"), false)
                .unwrap_err()
                .code,
            crate::error::E_NOT_FOUND
        );

        let launch = broker
            .launch_instance("org.test.broker", None, false)
            .unwrap();
        // Idempotent reuse when safe_mode matches
        let launch_again = broker
            .launch_instance("org.test.broker", None, false)
            .unwrap();
        assert_eq!(launch.instance_token, launch_again.instance_token);
        assert_eq!(broker.list_active_instances().len(), 1);
        assert!(broker.resolve_prefix(&launch.ephemeral_prefix).is_some());
        assert_eq!(broker.in_flight_count(), 0);
        assert!(!broker.cancel_request("nonexistent-req"));

        // Oversized JSON payload > 2 MB rejected with E_QUOTA_EXCEEDED
        let huge_resp = broker
            .handle_call(CapabilityRequest {
                request_id: "r_huge".into(),
                instance_token: launch.instance_token.clone(),
                capability: "native.host".into(),
                method: "ui_notify".into(),
                params: json!({"level": "info", "message": "a".repeat(MAX_IPC_JSON_BYTES + 128)}),
            })
            .await;
        assert!(!huge_resp.ok);
        assert_eq!(
            huge_resp.error.unwrap().code,
            crate::error::E_QUOTA_EXCEEDED
        );

        // handle_file_drop_detailed separates accepted (.txt) and rejected (.exe)
        let ok_file = dir.path().join("ok.txt");
        let bad_file = dir.path().join("bad.exe");
        std::fs::write(&ok_file, b"ok").unwrap();
        std::fs::write(&bad_file, b"nope").unwrap();
        let detailed = broker
            .handle_file_drop_detailed(&launch.instance_token, vec![ok_file, bad_file])
            .unwrap();
        assert_eq!(detailed["accepted"].as_array().unwrap().len(), 1);
        assert_eq!(detailed["rejected"].as_array().unwrap().len(), 1);
        assert_eq!(detailed["rejected"][0]["name"], "bad.exe");

        // Binary IPC edge cases: too short, bad header len, invalid JSON, bad capability, unsupported method
        assert_eq!(
            broker
                .handle_binary_call(vec![1, 2])
                .await
                .unwrap_err()
                .code,
            crate::error::E_QUOTA_EXCEEDED
        );
        assert_eq!(
            broker
                .handle_binary_call(vec![0, 0, 0, 0])
                .await
                .unwrap_err()
                .code,
            crate::error::E_INVALID_PARAMS
        );
        let mut bad_json_frame = Vec::new();
        bad_json_frame.extend_from_slice(&(3u32).to_le_bytes());
        bad_json_frame.extend_from_slice(b"{{{");
        assert_eq!(
            broker
                .handle_binary_call(bad_json_frame)
                .await
                .unwrap_err()
                .code,
            crate::error::E_INVALID_PARAMS
        );
        let wrong_cap = pack_binary_frame(
            &json!({
                "instance_token": launch.instance_token,
                "capability": "native.sqlite",
                "method": "read_bytes"
            }),
            &[],
        )
        .unwrap();
        assert_eq!(
            broker.handle_binary_call(wrong_cap).await.unwrap_err().code,
            crate::error::E_NOT_FOUND
        );
        let wrong_method = pack_binary_frame(
            &json!({
                "instance_token": launch.instance_token,
                "capability": "native.files",
                "method": "delete_all"
            }),
            &[],
        )
        .unwrap();
        assert_eq!(
            broker
                .handle_binary_call(wrong_method)
                .await
                .unwrap_err()
                .code,
            crate::error::E_NOT_FOUND
        );

        // Taint blocks POST on native.net and write_text on native.files
        broker
            .set_instance_tainted(&launch.instance_token, true)
            .unwrap();
        let taint_post = broker
            .handle_call(CapabilityRequest {
                request_id: "t_post".into(),
                instance_token: launch.instance_token.clone(),
                capability: "native.net".into(),
                method: "request".into(),
                params: json!({"method": "POST", "url": "https://api.ejemplo.org/mutate"}),
            })
            .await;
        assert!(!taint_post.ok);
        assert_eq!(
            taint_post.error.unwrap().code,
            crate::error::E_PERMISSION_DENIED
        );
        let taint_write = broker
            .handle_call(CapabilityRequest {
                request_id: "t_write".into(),
                instance_token: launch.instance_token.clone(),
                capability: "native.files".into(),
                method: "private_delete".into(),
                params: json!({"key": "a.txt"}),
            })
            .await;
        assert!(!taint_write.ok);
        assert_eq!(
            taint_write.error.unwrap().code,
            crate::error::E_PERMISSION_DENIED
        );

        // revoke_module_handles & unload_profile cleanly tear down active instance
        broker.revoke_module_handles("org.test.broker");
        broker.unload_profile("org.test.broker", DEFAULT_PROFILE_ID);
        assert!(broker.list_active_instances().is_empty());
        assert_eq!(
            broker
                .set_instance_tainted(&launch.instance_token, false)
                .unwrap_err()
                .code,
            crate::error::E_INVALID_PARAMS
        );
    }
}
