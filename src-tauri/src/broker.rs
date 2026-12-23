use crate::config::{AppPaths, PermissionsStore, DEFAULT_PROFILE_ID};
use crate::error::{CapabilityRequest, CapabilityResponse, HostError, HostResult};
use crate::plugins::files::FileHandleStore;
use crate::plugins::host::UiEventSink;
use crate::plugins::net::NetLimiter;
use crate::plugins::{files, host, net, sqlite, typst_pdf, DialogProvider};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

pub const MAX_IPC_JSON_BYTES: usize = 2 * 1024 * 1024; // 2 MB

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeCapability {
    Sqlite,
    Typst,
    Net,
    Files,
    Host,
}

impl NativeCapability {
    pub fn parse(s: &str) -> HostResult<Self> {
        match s {
            "native.sqlite" => Ok(Self::Sqlite),
            "native.typst" => Ok(Self::Typst),
            "native.net" => Ok(Self::Net),
            "native.files" => Ok(Self::Files),
            "native.host" => Ok(Self::Host),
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
    pub version: String,
    pub entry: String,
    pub dependencies: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LaunchInfo {
    pub instance_token: String,
    pub ephemeral_prefix: String,
    pub module_id: String,
    pub profile_id: String,
    pub version: String,
    pub entry: String,
    pub dependencies: Vec<String>,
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
    pub dialogs: Arc<dyn DialogProvider>,
    pub ui_sink: Arc<dyn UiEventSink>,
}

fn random_token(byte_len: usize) -> String {
    let mut buf = vec![0u8; byte_len];
    rand::thread_rng().fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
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
            dialogs,
            ui_sink,
        }
    }

    /// Launches an installed module instance, issuing a CSPRNG 256-bit `instance_token`
    /// and a 128-bit `ephemeral_prefix` for `paltaforma-rt` module code isolation.
    pub fn launch_instance(&self, module_id: &str) -> HostResult<LaunchInfo> {
        let store = PermissionsStore::load(&self.paths.permissions_path())?;
        let record = store.modules.get(module_id).ok_or_else(|| {
            HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
        })?;

        // Enforce single instance per (module_id, "default")
        if let Some(existing) = self
            .instances
            .lock()
            .unwrap()
            .values()
            .find(|i| i.module_id == module_id && i.profile_id == DEFAULT_PROFILE_ID)
            .cloned()
        {
            return Ok(LaunchInfo {
                instance_token: existing.instance_token,
                ephemeral_prefix: existing.ephemeral_prefix,
                module_id: existing.module_id,
                profile_id: existing.profile_id,
                version: existing.version,
                entry: existing.entry,
                dependencies: existing.dependencies,
            });
        }

        let instance_token = format!("tok_{}", random_token(32)); // 256-bit CSPRNG
        let ephemeral_prefix = random_token(16); // 128-bit CSPRNG

        let inst = ActiveInstance {
            instance_token: instance_token.clone(),
            ephemeral_prefix: ephemeral_prefix.clone(),
            module_id: record.module_id.clone(),
            profile_id: DEFAULT_PROFILE_ID.to_string(),
            version: record.version.clone(),
            entry: record.entry.clone(),
            dependencies: record.dependencies.clone(),
        };

        self.instances
            .lock()
            .unwrap()
            .insert(instance_token.clone(), inst.clone());
        self.prefixes
            .lock()
            .unwrap()
            .insert(ephemeral_prefix.clone(), instance_token.clone());

        Ok(LaunchInfo {
            instance_token,
            ephemeral_prefix,
            module_id: inst.module_id,
            profile_id: inst.profile_id,
            version: inst.version,
            entry: inst.entry,
            dependencies: inst.dependencies,
        })
    }

    pub fn resolve_prefix(&self, prefix: &str) -> Option<ActiveInstance> {
        let token = self.prefixes.lock().unwrap().get(prefix)?.clone();
        self.instances.lock().unwrap().get(&token).cloned()
    }

    pub fn unload_instance(&self, instance_token: &str) {
        let removed = self.instances.lock().unwrap().remove(instance_token);
        if let Some(inst) = removed {
            self.prefixes.lock().unwrap().remove(&inst.ephemeral_prefix);
            self.file_handles
                .revoke_instance(&inst.module_id, &inst.profile_id);
        }
        let mut inflight = self.in_flight.lock().unwrap();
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

    pub fn revoke_module_handles(&self, module_id: &str) {
        self.file_handles
            .revoke_instance(module_id, DEFAULT_PROFILE_ID);
    }

    pub fn cancel_request(&self, request_id: &str) -> bool {
        if let Some(req) = self.in_flight.lock().unwrap().get(request_id) {
            req.token.cancel();
            true
        } else {
            false
        }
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
            .unwrap()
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
        let scopes = record.granted_scopes.clone();

        let cap = NativeCapability::parse(&req.capability)?;

        let cancel = CancellationToken::new();
        self.in_flight.lock().unwrap().insert(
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
                )
                .await
            }
            NativeCapability::Typst => {
                typst_pdf::dispatch(
                    scopes.typst,
                    &req.method,
                    req.params,
                    cancel,
                    self.dialogs.clone(),
                )
                .await
            }
            NativeCapability::Net => {
                net::dispatch(
                    inst.module_id,
                    scopes.net,
                    self.net_limiter.clone(),
                    &req.method,
                    req.params,
                    cancel,
                )
                .await
            }
            NativeCapability::Files => {
                files::dispatch(
                    inst.module_id,
                    inst.profile_id,
                    scopes.files,
                    self.file_handles.clone(),
                    self.dialogs.clone(),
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
        };

        self.in_flight.lock().unwrap().remove(&req.request_id);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{GrantedScopes, InstalledModuleRecord, SqliteMode, SqliteScope};
    use crate::plugins::host::NoopUiSink;
    use serde_json::json;
    use std::collections::BTreeMap;
    use std::path::PathBuf;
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
    async fn enforces_instance_token_and_immediate_permission_revocation() {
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
                icon: None,
                dependencies: vec![],
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: GrantedScopes {
                    sqlite,
                    ..Default::default()
                },
            },
        );
        store.save(&paths.permissions_path()).unwrap();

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

        // Valid launch succeeds
        let launch = broker.launch_instance("org.test.app").unwrap();
        let ok = broker
            .handle_call(CapabilityRequest {
                request_id: "r2".into(),
                instance_token: launch.instance_token.clone(),
                capability: "native.host".into(),
                method: "app_profile_name".into(),
                params: json!({}),
            })
            .await;
        assert!(ok.ok);
        assert_eq!(ok.data.unwrap()["label"], "Principal");

        // Revoke SQLite permission on disk -> immediate denial on next call
        store
            .modules
            .get_mut("org.test.app")
            .unwrap()
            .granted_scopes
            .sqlite
            .clear();
        store.save(&paths.permissions_path()).unwrap();

        let denied = broker
            .handle_call(CapabilityRequest {
                request_id: "r3".into(),
                instance_token: launch.instance_token.clone(),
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

        // Unload invalidates token and prefix
        broker.unload_instance(&launch.instance_token);
        assert!(broker.resolve_prefix(&launch.ephemeral_prefix).is_none());
    }
}
