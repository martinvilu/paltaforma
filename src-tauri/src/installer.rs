use crate::bootstrap::RuntimeLock;
use crate::config::{
    default_profiles_map, AppPaths, InstalledModuleRecord, PermissionsStore, DEFAULT_PROFILE_ID,
};
use crate::error::{HostError, HostResult, E_FILE_TYPE_NOT_ALLOWED};
use crate::manifest::ModuleManifest;
use crate::plugins::sqlite::online_backup_file;
use crate::plugins::write_file_atomic;
use semver::Version;
use serde::Serialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use zip::ZipArchive;

pub const MAX_ZIP_COMPRESSED_BYTES: u64 = 10 * 1024 * 1024; // 10 MB
pub const MAX_ZIP_UNCOMPRESSED_BYTES: u64 = 50 * 1024 * 1024; // 50 MB
pub const MAX_ZIP_ENTRIES: usize = 1000;
pub const MAX_ZIP_RATIO: u64 = 100;
pub const MAX_ICON_PNG_BYTES: usize = 128 * 1024; // 128 KB

#[derive(Debug, Clone, Serialize)]
pub struct InstallInspection {
    pub module_id: String,
    pub name: String,
    pub summary: String,
    pub version: String,
    pub is_upgrade: bool,
    pub previous_version: Option<String>,
    pub requires_reconsent: bool,
    pub unsigned_local_warning: bool,
    pub permissions_summary: Vec<String>,
    pub high_impact_permissions: Vec<String>,
    pub added_permissions: Vec<String>,
    pub removed_permissions: Vec<String>,
    pub added_net_hosts: Vec<String>,
    pub removed_net_hosts: Vec<String>,
    // Fase 10 #488: Minisign verification for local `.palta` + sibling `.minisig`
    pub signature_verified: bool,
    pub signature_signer: Option<String>,
}

/// Fase 6 #252: Rich "Acerca de" metadata & integrity hash for an installed module.
#[derive(Debug, Clone, Serialize)]
pub struct ModuleAboutInfo {
    pub module_id: String,
    pub name: String,
    pub summary: String,
    pub version: String,
    pub author: Option<String>,
    pub license: Option<String>,
    pub min_host_version: String,
    pub python_api: String,
    pub dependencies: Vec<String>,
    pub package_sha256: String,
    pub installed_at: String,
    pub capabilities_summary: Vec<String>,
    pub allowed_net_hosts: Vec<String>,
}

/// Fase 6 #252: Builds the "Acerca de" capability and SHA-256 package summary for an installed app.
pub fn build_module_about_info(paths: &AppPaths, module_id: &str) -> HostResult<ModuleAboutInfo> {
    use sha2::{Digest, Sha256};

    let store = PermissionsStore::load(&paths.permissions_path())?;
    let rec = store
        .modules
        .get(module_id)
        .ok_or_else(|| HostError::not_found("Aplicación no instalada."))?;

    let manifest_raw = fs::read_to_string(paths.module_manifest_path(module_id))
        .map_err(|_| HostError::not_found("No se encontró el manifiesto instalado."))?;
    let manifest: ModuleManifest = toml::from_str(&manifest_raw)
        .map_err(|_| HostError::invalid_params("Manifiesto instalado con formato inválido."))?;

    let ver_dir = paths.module_version_dir(module_id, &rec.version);
    let mut rel_files: Vec<PathBuf> = Vec::new();
    fn collect_files(base: &Path, cur: &Path, out: &mut Vec<PathBuf>) {
        if let Ok(rd) = fs::read_dir(cur) {
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    collect_files(base, &p, out);
                } else if p.is_file() {
                    if let Ok(rel) = p.strip_prefix(base) {
                        out.push(rel.to_path_buf());
                    }
                }
            }
        }
    }
    collect_files(&ver_dir, &ver_dir, &mut rel_files);
    rel_files.sort();
    let mut hasher = Sha256::new();
    for rel in &rel_files {
        hasher.update(rel.to_string_lossy().replace('\\', "/").as_bytes());
        hasher.update(b"\0");
        if let Ok(bytes) = fs::read(ver_dir.join(rel)) {
            hasher.update(&bytes);
        }
        hasher.update(b"\n");
    }
    let package_sha256 = hex::encode(hasher.finalize());

    let mut allowed_net_hosts = Vec::new();
    if let Some(ref net) = rec.granted_scopes.net {
        allowed_net_hosts.extend(net.allowed_hosts.iter().cloned());
        allowed_net_hosts.extend(net.allowed_local_hosts.iter().cloned());
    }

    Ok(ModuleAboutInfo {
        module_id: manifest.module.id,
        name: manifest.module.name,
        summary: manifest.module.summary,
        version: rec.version.clone(),
        author: manifest.module.author,
        license: manifest.module.license,
        min_host_version: manifest.module.min_host_version,
        python_api: manifest.runtime.python_api,
        dependencies: manifest.runtime.dependencies,
        package_sha256,
        installed_at: rec.installed_at.clone(),
        capabilities_summary: rec.granted_scopes.human_readable_summaries(),
        allowed_net_hosts,
    })
}

/// Validates a relative path inside a ZIP archive (rejects `..`, root, prefixes, backslashes).
pub fn sanitize_zip_entry_path(raw: &str) -> HostResult<PathBuf> {
    if raw.contains('\\') || raw.starts_with('/') {
        return Err(HostError::permission_denied(
            "El archivo ZIP contiene una ruta absoluta o inválida (zip-slip bloqueado).",
        ));
    }
    let path = Path::new(raw);
    let mut clean = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Normal(c) => clean.push(c),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(HostError::permission_denied(
                    "El archivo ZIP contiene componentes de ruta prohibidos ('..').",
                ));
            }
        }
    }
    if clean.as_os_str().is_empty() {
        return Err(HostError::invalid_params("Entrada vacía en archivo ZIP."));
    }
    Ok(clean)
}

/// Reads a ZIP entry in streaming while enforcing uncompressed byte and ratio limits (SPEC.md §8.1).
fn read_zip_entry_bounded<R: Read>(
    entry: &mut zip::read::ZipFile<'_, R>,
    total_uncompressed: &mut u64,
    max_total: u64,
    compressed_archive_bytes: u64,
) -> HostResult<Vec<u8>> {
    // Reject symlinks stored in ZIP Unix mode (0o120000)
    if let Some(mode) = entry.unix_mode() {
        if (mode & 0o170000) == 0o120000 {
            return Err(HostError::permission_denied(
                "El paquete ZIP contiene enlaces simbólicos prohibidos.",
            ));
        }
    }

    let mut out = Vec::new();
    let mut buf = [0u8; 32 * 1024];
    loop {
        let n = entry
            .read(&mut buf)
            .map_err(|_| HostError::backend("Error al descomprimir archivo ZIP."))?;
        if n == 0 {
            break;
        }
        *total_uncompressed = total_uncompressed.saturating_add(n as u64);
        if *total_uncompressed > max_total {
            return Err(HostError::quota_exceeded(
                "El paquete ZIP supera el límite máximo descomprimido (protección anti zip-bomb).",
            ));
        }
        if compressed_archive_bytes > 0
            && (*total_uncompressed / compressed_archive_bytes.max(1)) > MAX_ZIP_RATIO
        {
            return Err(HostError::quota_exceeded(
                "Relación de compresión sospechosa (> 100:1, protección anti zip-bomb).",
            ));
        }
        out.extend_from_slice(&buf[..n]);
    }
    Ok(out)
}

pub fn inspect_local_zip(
    paths: &AppPaths,
    zip_path: &Path,
    lock: &RuntimeLock,
) -> HostResult<InstallInspection> {
    let meta = fs::metadata(zip_path)
        .map_err(|_| HostError::not_found("El archivo .zip seleccionado no existe."))?;
    let comp_bytes = meta.len();
    if comp_bytes > MAX_ZIP_COMPRESSED_BYTES {
        return Err(HostError::quota_exceeded(
            "El paquete .zip supera el tamaño máximo permitido (10 MB).",
        ));
    }

    let file = File::open(zip_path)
        .map_err(|_| HostError::backend("No se pudo abrir el paquete .zip."))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|_| HostError::invalid_params("El archivo no es un ZIP válido."))?;

    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(HostError::quota_exceeded(
            "El paquete .zip supera el máximo de 1.000 entradas.",
        ));
    }

    let mut total_uncompressed = 0u64;
    let mut manifest_bytes: Option<Vec<u8>> = None;
    let mut entry_names = Vec::new();

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|_| HostError::backend("Error al leer entrada del ZIP."))?;
        if entry.is_dir() {
            continue;
        }
        let clean = sanitize_zip_entry_path(entry.name())?;
        let data = read_zip_entry_bounded(
            &mut entry,
            &mut total_uncompressed,
            MAX_ZIP_UNCOMPRESSED_BYTES,
            comp_bytes,
        )?;
        let data_len = data.len();
        let clean_str = clean.to_string_lossy().to_string();
        if clean_str == "module.toml" {
            manifest_bytes = Some(data);
        }
        entry_names.push((clean_str, data_len));
    }

    let manifest_raw = manifest_bytes.ok_or_else(|| {
        HostError::invalid_params("El paquete .zip no contiene module.toml en la raíz.")
    })?;
    let manifest_str = String::from_utf8(manifest_raw)
        .map_err(|_| HostError::invalid_params("module.toml no es UTF-8 válido."))?;

    let (manifest, scopes) =
        ModuleManifest::parse_and_validate(&manifest_str, &lock.allowed_packages_set())?;

    if !entry_names.iter().any(|(n, _)| n == &manifest.module.entry) {
        return Err(HostError::invalid_params(format!(
            "El archivo de entrada '{}' no existe dentro del .zip.",
            manifest.module.entry
        )));
    }
    if let Some(ref ui_entry) = manifest.ui.entry {
        if !entry_names.iter().any(|(n, _)| n == ui_entry) {
            return Err(HostError::invalid_params(format!(
                "El archivo ui.entry '{}' no existe dentro del paquete.",
                ui_entry
            )));
        }
    }

    // Validate PNG icon if declared (SPEC.md §3.3 & §8.1)
    if let Some(icon_rel) = &manifest.module.icon {
        let mut archive2 = ZipArchive::new(
            File::open(zip_path).map_err(|_| HostError::backend("Error al reabrir ZIP."))?,
        )
        .map_err(|_| HostError::backend("Error al reabrir ZIP."))?;
        let icon_entry = archive2.by_name(icon_rel).map_err(|_| {
            HostError::invalid_params(format!("El ícono '{icon_rel}' no existe en el .zip."))
        })?;
        let mut icon_data = Vec::new();
        icon_entry
            .take((MAX_ICON_PNG_BYTES + 1) as u64)
            .read_to_end(&mut icon_data)
            .map_err(|_| HostError::backend("No se pudo leer el ícono PNG."))?;
        if icon_data.len() > MAX_ICON_PNG_BYTES {
            return Err(HostError::quota_exceeded(
                "El ícono PNG supera el límite de 128 KB.",
            ));
        }
        if !icon_data.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err(HostError::new(
                E_FILE_TYPE_NOT_ALLOWED,
                "El ícono debe ser un PNG válido (no se admite SVG en Fase 1).",
                false,
            ));
        }
    }

    let store = PermissionsStore::load(&paths.permissions_path())?;
    let mut is_upgrade = false;
    let mut previous_version = None;
    let mut requires_reconsent = true;

    let new_summaries = scopes.human_readable_summaries();
    let mut high_impact_permissions = Vec::new();
    if let Some(ref sc) = scopes.sidecar {
        high_impact_permissions.push(format!(
            "Sidecar nativo ({:?}): {}",
            sc.trust_level,
            sc.allowed_sidecars.join(", ")
        ));
    }
    if let Some(ref net) = scopes.net {
        if net.allow_local_http || !net.allowed_local_hosts.is_empty() {
            high_impact_permissions.push(format!(
                "Acceso a red local/LAN ({}): {}",
                if net.allow_local_http {
                    "HTTP sin cifrar habilitado"
                } else {
                    "solo HTTPS local"
                },
                if net.allowed_local_hosts.is_empty() {
                    "hosts locales".to_string()
                } else {
                    net.allowed_local_hosts.join(", ")
                }
            ));
        }
    }
    if let Some(ref fl) = scopes.folders {
        if !fl.read_only {
            high_impact_permissions.push(
                "Carpetas persistentes con escritura en disco fuera del sandbox.".to_string(),
            );
        }
    }

    let mut added_permissions = Vec::new();
    let mut removed_permissions = Vec::new();
    let mut added_net_hosts = Vec::new();
    let mut removed_net_hosts = Vec::new();

    if let Some(existing) = store.modules.get(&manifest.module.id) {
        let old_ver = Version::parse(&existing.version).unwrap_or_else(|_| Version::new(0, 0, 0));
        let new_ver = Version::parse(&manifest.module.version).expect("validated semver");
        if new_ver < old_ver {
            return Err(HostError::invalid_params(format!(
                "No se permiten downgrades (instalada: {old_ver}, paquete: {new_ver}). Desinstalá la app primero si querés volver atrás."
            )));
        }
        is_upgrade = new_ver > old_ver;
        previous_version = Some(existing.version.clone());
        requires_reconsent = scopes.expands_over(&existing.granted_scopes);

        // Fase 5 #203: Compute added/removed permissions diff vs currently installed version
        let old_summaries = existing.granted_scopes.human_readable_summaries();
        for s in &new_summaries {
            if !old_summaries.contains(s) {
                added_permissions.push(s.clone());
            }
        }
        for s in &old_summaries {
            if !new_summaries.contains(s) {
                removed_permissions.push(s.clone());
            }
        }

        // Fase 6 #289: Specifically highlight new/removed [permissions.net] hosts on upgrade
        let collect_hosts = |net_opt: Option<&crate::config::NetScope>| -> Vec<String> {
            let mut out = Vec::new();
            if let Some(n) = net_opt {
                for h in &n.allowed_hosts {
                    if !out.contains(h) {
                        out.push(h.clone());
                    }
                }
                for h in &n.allowed_local_hosts {
                    if !out.contains(h) {
                        out.push(h.clone());
                    }
                }
            }
            out
        };
        let old_hosts = collect_hosts(existing.granted_scopes.net.as_ref());
        let new_hosts = collect_hosts(scopes.net.as_ref());
        for h in &new_hosts {
            if !old_hosts.contains(h) {
                added_net_hosts.push(h.clone());
            }
        }
        for h in &old_hosts {
            if !new_hosts.contains(h) {
                removed_net_hosts.push(h.clone());
            }
        }
    }

    // Fase 10 #488: Check for sibling `<package>.minisig` and verify against trusted subscription pubkeys
    let mut signature_verified = false;
    let mut signature_signer: Option<String> = None;
    let sig_path = PathBuf::from(format!("{}.minisig", zip_path.display()));
    if sig_path.is_file() {
        if let (Ok(pkg_bytes), Ok(sig_str)) = (fs::read(zip_path), fs::read_to_string(&sig_path)) {
            let gs = crate::config::GlobalSettings::load_or_default(&paths.settings_path());
            let trusted: Vec<(String, String)> = gs
                .registry_subscriptions
                .iter()
                .filter(|s| !s.pubkey.trim().is_empty())
                .map(|s| (s.label.clone(), s.pubkey.clone()))
                .collect();
            if let Some(signer) =
                crate::registry::verify_package_minisig(&pkg_bytes, &sig_str, &trusted)
            {
                signature_verified = true;
                signature_signer = Some(signer);
            }
        }
    }

    Ok(InstallInspection {
        module_id: manifest.module.id,
        name: manifest.module.name,
        summary: manifest.module.summary,
        version: manifest.module.version,
        is_upgrade,
        previous_version,
        requires_reconsent,
        unsigned_local_warning: !signature_verified,
        permissions_summary: new_summaries,
        high_impact_permissions,
        added_permissions,
        removed_permissions,
        added_net_hosts,
        removed_net_hosts,
        signature_verified,
        signature_signer,
    })
}

pub fn confirm_install_local_zip(
    paths: &AppPaths,
    zip_path: &Path,
    lock: &RuntimeLock,
) -> HostResult<InstalledModuleRecord> {
    // Re-validate everything before extracting
    let inspection = inspect_local_zip(paths, zip_path, lock)?;
    let comp_bytes = fs::metadata(zip_path)
        .map_err(|_| HostError::not_found("El archivo .zip no existe."))?
        .len();

    let file = File::open(zip_path)
        .map_err(|_| HostError::backend("No se pudo abrir el paquete .zip."))?;
    let mut archive =
        ZipArchive::new(file).map_err(|_| HostError::invalid_params("ZIP inválido."))?;

    let mut total_uncompressed = 0u64;
    let mut files_to_write: Vec<(PathBuf, Vec<u8>)> = Vec::new();
    let mut manifest_str = String::new();

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|_| HostError::backend("Error al leer entrada del ZIP."))?;
        if entry.is_dir() {
            continue;
        }
        let clean = sanitize_zip_entry_path(entry.name())?;
        let data = read_zip_entry_bounded(
            &mut entry,
            &mut total_uncompressed,
            MAX_ZIP_UNCOMPRESSED_BYTES,
            comp_bytes,
        )?;
        if clean == Path::new("module.toml") {
            manifest_str = String::from_utf8(data.clone())
                .map_err(|_| HostError::invalid_params("module.toml no es UTF-8 válido."))?;
        }
        files_to_write.push((clean, data));
    }

    let (manifest, mut scopes) =
        ModuleManifest::parse_and_validate(&manifest_str, &lock.allowed_packages_set())?;

    let mut store = PermissionsStore::load(&paths.permissions_path())?;
    let existing_rec = store.modules.get(&manifest.module.id).cloned();

    // Preserve previously approved user hosts on upgrade
    if let (Some(prev), Some(ref mut new_net)) = (
        existing_rec
            .as_ref()
            .and_then(|r| r.granted_scopes.net.as_ref()),
        &mut scopes.net,
    ) {
        if new_net.allow_user_urls {
            new_net.approved_user_hosts = prev.approved_user_hosts.clone();
        }
    }

    let mut profiles = existing_rec
        .as_ref()
        .map(|r| r.profiles.clone())
        .unwrap_or_else(default_profiles_map);

    // On upgrade, back up existing SQLite DBs across ALL profiles in `backups/` (SPEC.md §8.1)
    if inspection.is_upgrade {
        let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
        for pid in profiles.keys() {
            let db_dir = paths.profile_db_dir(&manifest.module.id, pid);
            let backups_dir = paths.profile_backups_dir(&manifest.module.id, pid);
            if let Ok(entries) = fs::read_dir(&db_dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.extension().and_then(|e| e.to_str()) == Some("db") {
                        if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                            let dst = backups_dir.join(format!("{stem}_preupgrade_{stamp}.db"));
                            let _ = online_backup_file(&p, &dst);
                        }
                    }
                }
            }
        }
    }

    let version_dir = paths.module_version_dir(&manifest.module.id, &manifest.module.version);
    if version_dir.exists() {
        fs::remove_dir_all(&version_dir)
            .map_err(|_| HostError::backend("No se pudo limpiar versión previa."))?;
    }
    fs::create_dir_all(&version_dir)
        .map_err(|_| HostError::backend("No se pudo crear directorio de versión."))?;

    for (rel, data) in files_to_write {
        let target = version_dir.join(rel);
        write_file_atomic(&target, &data)?;
    }

    write_file_atomic(
        &paths.module_manifest_path(&manifest.module.id),
        manifest_str.as_bytes(),
    )?;
    fs::create_dir_all(paths.profile_db_dir(&manifest.module.id, DEFAULT_PROFILE_ID))
        .map_err(|_| HostError::backend("No se pudo crear directorio del perfil default."))?;

    let dependencies: Vec<String> = manifest
        .runtime
        .dependencies
        .iter()
        .map(|d| crate::manifest::extract_package_name(d))
        .collect();

    if !profiles.contains_key(DEFAULT_PROFILE_ID) {
        profiles = default_profiles_map();
    }

    let exchange_feeds = manifest.validated_exchange_feeds();
    let record = InstalledModuleRecord {
        module_id: manifest.module.id.clone(),
        name: manifest.module.name,
        summary: manifest.module.summary,
        category: manifest.module.category,
        keywords: manifest.module.keywords,
        version: manifest.module.version,
        entry: manifest.module.entry,
        ui_mode: manifest.ui.mode,
        iframe_entry: manifest.ui.entry,
        icon: manifest.module.icon,
        dependencies,
        supports_profiles: manifest.module.supports_profiles,
        profiles,
        installed_at: chrono::Utc::now().to_rfc3339(),
        granted_scopes: scopes,
        exchange_feeds,
    };

    store
        .modules
        .insert(manifest.module.id.clone(), record.clone());
    store.save(&paths.permissions_path())?;

    // QoL #89: Keep only current + immediately previous version on disk to save space
    if inspection.is_upgrade {
        prune_old_module_versions(
            paths,
            &manifest.module.id,
            &record.version,
            inspection.previous_version.as_deref(),
        );
    }

    Ok(record)
}

/// Prunes old extracted module version directories, retaining only the active version
/// and the immediately previous version (QoL #89).
pub fn prune_old_module_versions(
    paths: &AppPaths,
    module_id: &str,
    active_version: &str,
    previous_version: Option<&str>,
) {
    let versions_root = paths.module_root(module_id).join("versions");
    let Ok(entries) = fs::read_dir(&versions_root) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name == active_version || previous_version == Some(name) {
            continue;
        }
        let _ = fs::remove_dir_all(&p);
    }
}

/// Installs or hot-reloads an unpacked local module directory directly for developer iteration (QoL #92).
pub fn install_or_reload_local_dir(
    paths: &AppPaths,
    dir_path: &Path,
    lock: &RuntimeLock,
) -> HostResult<InstalledModuleRecord> {
    if !dir_path.is_dir() {
        return Err(HostError::not_found(
            "La carpeta de desarrollo indicada no existe.",
        ));
    }
    let manifest_file = dir_path.join("module.toml");
    let manifest_str = fs::read_to_string(&manifest_file).map_err(|_| {
        HostError::invalid_params("La carpeta seleccionada no contiene module.toml en la raíz.")
    })?;
    let (manifest, mut scopes) =
        ModuleManifest::parse_and_validate(&manifest_str, &lock.allowed_packages_set())?;

    if !dir_path.join(&manifest.module.entry).is_file() {
        return Err(HostError::invalid_params(format!(
            "El archivo de entrada '{}' no existe en la carpeta local.",
            manifest.module.entry
        )));
    }

    let mut store = PermissionsStore::load(&paths.permissions_path())?;
    let existing_rec = store.modules.get(&manifest.module.id).cloned();
    if let (Some(prev), Some(ref mut new_net)) = (
        existing_rec
            .as_ref()
            .and_then(|r| r.granted_scopes.net.as_ref()),
        &mut scopes.net,
    ) {
        if new_net.allow_user_urls {
            new_net.approved_user_hosts = prev.approved_user_hosts.clone();
        }
    }

    let version_dir = paths.module_version_dir(&manifest.module.id, &manifest.module.version);
    if version_dir.exists() {
        fs::remove_dir_all(&version_dir)
            .map_err(|_| HostError::backend("No se pudo limpiar la versión local previa."))?;
    }
    copy_dir_files_safe(dir_path, &version_dir, 0)?;

    write_file_atomic(
        &paths.module_manifest_path(&manifest.module.id),
        manifest_str.as_bytes(),
    )?;
    fs::create_dir_all(paths.profile_db_dir(&manifest.module.id, DEFAULT_PROFILE_ID))
        .map_err(|_| HostError::backend("No se pudo crear directorio del perfil default."))?;

    let mut profiles = existing_rec
        .as_ref()
        .map(|r| r.profiles.clone())
        .unwrap_or_else(default_profiles_map);
    if !profiles.contains_key(DEFAULT_PROFILE_ID) {
        profiles = default_profiles_map();
    }

    let dependencies: Vec<String> = manifest
        .runtime
        .dependencies
        .iter()
        .map(|d| crate::manifest::extract_package_name(d))
        .collect();

    let exchange_feeds = manifest.validated_exchange_feeds();
    let record = InstalledModuleRecord {
        module_id: manifest.module.id.clone(),
        name: manifest.module.name,
        summary: manifest.module.summary,
        category: manifest.module.category,
        keywords: manifest.module.keywords,
        version: manifest.module.version,
        entry: manifest.module.entry,
        ui_mode: manifest.ui.mode,
        iframe_entry: manifest.ui.entry,
        icon: manifest.module.icon,
        dependencies,
        supports_profiles: manifest.module.supports_profiles,
        profiles,
        installed_at: chrono::Utc::now().to_rfc3339(),
        granted_scopes: scopes,
        exchange_feeds,
    };

    store
        .modules
        .insert(manifest.module.id.clone(), record.clone());
    store.save(&paths.permissions_path())?;
    Ok(record)
}

fn copy_dir_files_safe(src: &Path, dst: &Path, depth: usize) -> HostResult<()> {
    if depth > 8 {
        return Err(HostError::quota_exceeded(
            "La carpeta del módulo supera la profundidad máxima permitida.",
        ));
    }
    fs::create_dir_all(dst)
        .map_err(|_| HostError::backend("No se pudo crear directorio destino del módulo."))?;
    for entry in fs::read_dir(src)
        .map_err(|_| HostError::backend("No se pudo leer la carpeta del módulo."))?
        .flatten()
    {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') || name_str == "__pycache__" || name_str == "node_modules" {
            continue;
        }
        let sp = entry.path();
        let Ok(meta) = fs::symlink_metadata(&sp) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let dp = dst.join(&name);
        if meta.is_dir() {
            copy_dir_files_safe(&sp, &dp, depth + 1)?;
        } else if meta.is_file() {
            let bytes = fs::read(&sp)
                .map_err(|_| HostError::backend("No se pudo copiar archivo del módulo local."))?;
            write_file_atomic(&dp, &bytes)?;
        }
    }
    Ok(())
}

pub fn uninstall_module(paths: &AppPaths, module_id: &str, delete_data: bool) -> HostResult<()> {
    let mut store = PermissionsStore::load(&paths.permissions_path())?;
    store.modules.remove(module_id);
    store.save(&paths.permissions_path())?;
    // SPEC.md §12.2 #7: Revoke and remove all exchange links involving the uninstalled app immediately.
    let _ = crate::plugins::exchange::ExchangeLinksStore::remove_links_for_module(paths, module_id);

    let mod_root = paths.module_root(module_id);
    if delete_data {
        if mod_root.exists() {
            fs::remove_dir_all(&mod_root)
                .map_err(|_| HostError::backend("No se pudieron eliminar los datos del módulo."))?;
        }
    } else {
        // Keep `profiles/` intact so user can reinstall later (SPEC.md §9.1)
        let versions = mod_root.join("versions");
        if versions.exists() {
            let _ = fs::remove_dir_all(versions);
        }
        let manifest = paths.module_manifest_path(module_id);
        if manifest.exists() {
            let _ = fs::remove_file(manifest);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn build_zip(path: &Path, files: &[(&str, &[u8])]) {
        let f = File::create(path).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default();
        for (name, bytes) in files {
            zw.start_file(*name, opts).unwrap();
            zw.write_all(bytes).unwrap();
        }
        zw.finish().unwrap();
    }

    #[test]
    fn blocks_zip_slip_and_installs_valid_package_with_upgrade_and_downgrade_checks() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        let lock = RuntimeLock::embedded().unwrap();

        // Zip-slip blocked
        let evil_zip = dir.path().join("evil.zip");
        build_zip(&evil_zip, &[("../outside.txt", b"boom")]);
        assert!(inspect_local_zip(&paths, &evil_zip, &lock).is_err());

        // Valid v1.0.0
        let v1_manifest = r#"
[module]
id = "org.ejemplo.demo"
name = "Demo"
summary = "App de prueba"
version = "1.0.0"
min_host_version = "0.1.0"
entry = "main.py"

[runtime]
python_api = "3.12"
dependencies = ["pydantic>=2.7,<3.0"]

[ui]
mode = "declarative"

[permissions.sqlite.principal]
mode = "read_write"
max_size_mb = 50
"#;
        let v1_zip = dir.path().join("demo-1.0.0.zip");
        build_zip(
            &v1_zip,
            &[
                ("module.toml", v1_manifest.as_bytes()),
                ("main.py", b"async def init(): pass\n"),
            ],
        );

        let insp = inspect_local_zip(&paths, &v1_zip, &lock).unwrap();
        assert!(insp.unsigned_local_warning);
        assert!(!insp.is_upgrade);

        let rec = confirm_install_local_zip(&paths, &v1_zip, &lock).unwrap();
        assert_eq!(rec.version, "1.0.0");

        // Upgrade to v1.1.0 with expanded net scope triggers requires_reconsent
        let v2_manifest = format!(
            "{}\n[permissions.net]\nallowed_hosts = [\"api.dolarapi.com\"]\nallowed_methods = [\"GET\"]\n",
            v1_manifest.replace("1.0.0", "1.1.0")
        );
        let v2_zip = dir.path().join("demo-1.1.0.zip");
        build_zip(
            &v2_zip,
            &[
                ("module.toml", v2_manifest.as_bytes()),
                ("main.py", b"async def init(): pass\n"),
            ],
        );
        let insp2 = inspect_local_zip(&paths, &v2_zip, &lock).unwrap();
        assert!(insp2.is_upgrade);
        assert!(insp2.requires_reconsent);
        // Fase 6 #289: New host explicitly highlighted
        assert_eq!(insp2.added_net_hosts, vec!["api.dolarapi.com".to_string()]);
        confirm_install_local_zip(&paths, &v2_zip, &lock).unwrap();

        // Fase 6 #252: About info includes version, deps & deterministic SHA-256
        let about = build_module_about_info(&paths, "org.ejemplo.demo").unwrap();
        assert_eq!(about.version, "1.1.0");
        assert_eq!(about.package_sha256.len(), 64);
        assert_eq!(
            about.allowed_net_hosts,
            vec!["api.dolarapi.com".to_string()]
        );

        // Downgrade back to v1.0.0 rejected
        assert!(inspect_local_zip(&paths, &v1_zip, &lock).is_err());

        // Uninstall keeping data preserves profile directory
        uninstall_module(&paths, "org.ejemplo.demo", false).unwrap();
        assert!(paths
            .profile_db_dir("org.ejemplo.demo", DEFAULT_PROFILE_ID)
            .exists());
    }
}
