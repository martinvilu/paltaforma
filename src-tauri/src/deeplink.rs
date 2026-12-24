use crate::config::{validate_profile_id, DEFAULT_PROFILE_ID};
use crate::error::{HostError, HostResult};
use crate::manifest::validate_module_id;
use crate::plugins::{sanitize_suggested_name, write_file_atomic};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use url::Url;

pub const MAX_DEEPLINK_PARAMS: usize = 16;
pub const MAX_DEEPLINK_VALUE_LEN: usize = 512;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ParsedDeepLink {
    pub module_id: String,
    pub profile_id: String,
    pub tab: Option<String>,
    pub action: Option<String>,
    pub safe_mode: bool,
    pub params: BTreeMap<String, String>,
    pub raw_uri: String,
    pub tainted: bool,
}

/// Parses and validates an external `paltaforma://open/<module_id>?profile=...&action=...` URI.
/// Always flags the resulting event as `tainted = true` so `CapabilityBroker` restricts
/// high-privilege mutations until the user confirms inside the shell (SPEC.md Apéndice A — Fase 3).
pub fn parse_paltaforma_uri(raw: &str) -> HostResult<ParsedDeepLink> {
    let trimmed = raw.trim();
    if trimmed.len() > 2048 {
        return Err(HostError::invalid_params(
            "El enlace paltaforma:// supera la longitud máxima permitida (2048 bytes).",
        ));
    }
    let url = Url::parse(trimmed)
        .map_err(|_| HostError::invalid_params("URI paltaforma:// mal formada."))?;
    if url.scheme() != "paltaforma" {
        return Err(HostError::invalid_params(
            "El esquema del enlace debe ser paltaforma://.",
        ));
    }
    let verb = url.host_str().unwrap_or("");
    if verb != "open" {
        return Err(HostError::invalid_params(format!(
            "Acción de enlace no soportada: '{verb}' (solo se admite 'paltaforma://open/<module_id>')."
        )));
    }
    let module_id = url.path().trim_matches('/').to_string();
    validate_module_id(&module_id)?;

    let mut profile_id = DEFAULT_PROFILE_ID.to_string();
    let mut tab: Option<String> = None;
    let mut action: Option<String> = None;
    let mut safe_mode = false;
    let mut params = BTreeMap::new();

    for (k, v) in url.query_pairs() {
        let key = k.trim();
        let val = v.trim();
        if val.len() > MAX_DEEPLINK_VALUE_LEN {
            return Err(HostError::invalid_params(
                "Parámetro de enlace paltaforma:// demasiado largo.",
            ));
        }
        match key {
            "profile" => {
                validate_profile_id(val)?;
                profile_id = val.to_string();
            }
            "tab" => {
                if val.is_empty()
                    || val.len() > 64
                    || !val
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
                {
                    return Err(HostError::invalid_params(
                        "Identificador de pestaña inválido en enlace paltaforma://.",
                    ));
                }
                tab = Some(val.to_string());
            }
            "action" => {
                if val.is_empty()
                    || val.len() > 64
                    || !val
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
                {
                    return Err(HostError::invalid_params(
                        "Nombre de acción inválido en enlace paltaforma://.",
                    ));
                }
                action = Some(val.to_string());
            }
            "safe" | "safe_mode" => {
                safe_mode = matches!(
                    val.to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes" | "si"
                );
            }
            other => {
                if params.len() >= MAX_DEEPLINK_PARAMS {
                    return Err(HostError::invalid_params(
                        "Demasiados parámetros en el enlace paltaforma://.",
                    ));
                }
                params.insert(other.to_string(), val.to_string());
            }
        }
    }

    Ok(ParsedDeepLink {
        module_id,
        profile_id,
        tab,
        action,
        safe_mode,
        params,
        raw_uri: trimmed.to_string(),
        tainted: true,
    })
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SchemeHandlerStatus {
    pub registered: bool,
    pub exec_matches: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct KioskLaunchConfig {
    pub module_id: String,
    pub profile_id: String,
}

/// Fase 9 #402: Parses `--app <module_id>` and optional `--profile <profile_id>` CLI flags
/// to launch paltaforma in single-app kiosk mode.
pub fn parse_kiosk_args(args: &[String]) -> Option<KioskLaunchConfig> {
    let mut app_id: Option<String> = None;
    let mut profile_id = DEFAULT_PROFILE_ID.to_string();
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "--app" {
            if let Some(v) = args.get(i + 1) {
                app_id = Some(v.trim().to_string());
                i += 1;
            }
        } else if let Some(v) = a.strip_prefix("--app=") {
            app_id = Some(v.trim().to_string());
        } else if a == "--profile" {
            if let Some(v) = args.get(i + 1) {
                profile_id = v.trim().to_string();
                i += 1;
            }
        } else if let Some(v) = a.strip_prefix("--profile=") {
            profile_id = v.trim().to_string();
        }
        i += 1;
    }
    let module_id = app_id?;
    validate_module_id(&module_id).ok()?;
    validate_profile_id(&profile_id).ok()?;
    Some(KioskLaunchConfig {
        module_id,
        profile_id,
    })
}

/// Fase 9 #410: Checks whether the `paltaforma://` scheme handler is registered and points to the current executable.
pub fn check_scheme_handler_status() -> SchemeHandlerStatus {
    #[cfg(target_os = "linux")]
    {
        let exec_path = std::env::var("APPIMAGE")
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(|| {
                std::env::current_exe()
                    .ok()
                    .map(|p| p.to_string_lossy().to_string())
            })
            .unwrap_or_else(|| "paltaforma".to_string());

        let Ok(home) = std::env::var("HOME") else {
            return SchemeHandlerStatus {
                registered: false,
                exec_matches: false,
                detail: "No se pudo resolver $HOME.".to_string(),
            };
        };
        let desktop_file = PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("applications")
            .join("paltaforma-handler.desktop");
        if !desktop_file.is_file() {
            return SchemeHandlerStatus {
                registered: false,
                exec_matches: false,
                detail: "No registrado en ~/.local/share/applications/paltaforma-handler.desktop."
                    .to_string(),
            };
        }
        let raw = std::fs::read_to_string(&desktop_file).unwrap_or_default();
        let exec_matches = raw.contains(&exec_path);
        SchemeHandlerStatus {
            registered: true,
            exec_matches,
            detail: if exec_matches {
                format!("Registrado y sincronizado con el binario actual ({exec_path}).")
            } else {
                "Registrado, pero apunta a otra ubicación del binario (conviene re-registrar)."
                    .to_string()
            },
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        SchemeHandlerStatus {
            registered: true,
            exec_matches: true,
            detail: "Esquema paltaforma:// gestionado por el instalador del sistema.".to_string(),
        }
    }
}

/// Registers the `paltaforma://` URI scheme handler at runtime (including AppImage on Linux).
pub fn register_os_scheme_handler() -> HostResult<String> {
    #[cfg(target_os = "linux")]
    {
        let exec_path = std::env::var("APPIMAGE")
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(|| {
                std::env::current_exe()
                    .ok()
                    .map(|p| p.to_string_lossy().to_string())
            })
            .unwrap_or_else(|| "paltaforma".to_string());

        let home = std::env::var("HOME")
            .map(PathBuf::from)
            .map_err(|_| HostError::backend("No se pudo resolver $HOME."))?;
        let desktop_file = home
            .join(".local")
            .join("share")
            .join("applications")
            .join("paltaforma-handler.desktop");

        let content = format!(
            "[Desktop Entry]\n\
             Type=Application\n\
             Name=paltaforma\n\
             Exec=\"{exec_path}\" %u\n\
             Terminal=false\n\
             NoDisplay=true\n\
             MimeType=x-scheme-handler/paltaforma;\n"
        );
        write_file_atomic(&desktop_file, content.as_bytes())?;
        let _ = std::process::Command::new("xdg-mime")
            .args([
                "default",
                "paltaforma-handler.desktop",
                "x-scheme-handler/paltaforma",
            ])
            .status();
        Ok(desktop_file.to_string_lossy().to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok("Esquema paltaforma:// registrado mediante el instalador del sistema.".to_string())
    }
}

/// Creates a desktop shortcut that opens `(module_id, profile_id)` directly via `paltaforma://`,
/// embedding the app's custom PNG icon when available (QoL #20) and optional read-only Safe Mode (Fase 5 #209).
pub fn create_app_shortcut(
    target_dir: &Path,
    module_id: &str,
    module_name: &str,
    profile_id: &str,
    profile_label: &str,
    icon_path: Option<&Path>,
) -> HostResult<PathBuf> {
    create_app_shortcut_with_mode(
        target_dir,
        module_id,
        module_name,
        profile_id,
        profile_label,
        icon_path,
        false,
    )
}

/// Fase 10 #460: Wraps a PNG icon inside a standards-compliant Windows `.ico` container (Vista+ PNG-in-ICO).
pub fn build_ico_from_png(png_bytes: &[u8]) -> HostResult<Vec<u8>> {
    if png_bytes.len() < 24 || !png_bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(HostError::invalid_params(
            "Ícono PNG inválido para generar .ico.",
        ));
    }
    let width = u32::from_be_bytes([png_bytes[16], png_bytes[17], png_bytes[18], png_bytes[19]]);
    let height = u32::from_be_bytes([png_bytes[20], png_bytes[21], png_bytes[22], png_bytes[23]]);
    let w_byte = if width >= 256 { 0u8 } else { width as u8 };
    let h_byte = if height >= 256 { 0u8 } else { height as u8 };
    let data_len = png_bytes.len() as u32;
    let offset = 22u32; // 6-byte ICONDIR + 16-byte ICONDIRENTRY

    let mut out = Vec::with_capacity(22 + png_bytes.len());
    // ICONDIR
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // Type = ICO
    out.extend_from_slice(&1u16.to_le_bytes()); // Count = 1
                                                // ICONDIRENTRY
    out.push(w_byte);
    out.push(h_byte);
    out.push(0); // ColorCount
    out.push(0); // Reserved
    out.extend_from_slice(&1u16.to_le_bytes()); // Planes
    out.extend_from_slice(&32u16.to_le_bytes()); // BitCount
    out.extend_from_slice(&data_len.to_le_bytes());
    out.extend_from_slice(&offset.to_le_bytes());
    out.extend_from_slice(png_bytes);
    Ok(out)
}

/// Fase 10 #460: Wraps a PNG icon in a valid Apple `.icns` container (`icns` magic + OSType block).
pub fn build_icns_from_png(png_bytes: &[u8]) -> HostResult<Vec<u8>> {
    if png_bytes.len() < 24 || !png_bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(HostError::invalid_params(
            "Ícono PNG inválido para generar .icns.",
        ));
    }
    let width = u32::from_be_bytes([png_bytes[16], png_bytes[17], png_bytes[18], png_bytes[19]]);
    let ostype: &[u8; 4] = if width >= 512 {
        b"ic09"
    } else if width >= 256 {
        b"ic08"
    } else {
        b"ic07"
    };
    let chunk_len = (8usize + png_bytes.len()) as u32;
    let total_len = (8usize + chunk_len as usize) as u32;
    let mut out = Vec::with_capacity(total_len as usize);
    out.extend_from_slice(b"icns");
    out.extend_from_slice(&total_len.to_be_bytes());
    out.extend_from_slice(ostype);
    out.extend_from_slice(&chunk_len.to_be_bytes());
    out.extend_from_slice(png_bytes);
    Ok(out)
}

/// Fase 5 #209: Creates a desktop shortcut optionally launching the target app in read-only Safe Mode.
#[allow(unused_variables)]
pub fn create_app_shortcut_with_mode(
    target_dir: &Path,
    module_id: &str,
    module_name: &str,
    profile_id: &str,
    profile_label: &str,
    icon_path: Option<&Path>,
    safe_mode: bool,
) -> HostResult<PathBuf> {
    validate_module_id(module_id)?;
    validate_profile_id(profile_id)?;
    let uri = if safe_mode {
        format!("paltaforma://open/{module_id}?profile={profile_id}&safe=1")
    } else {
        format!("paltaforma://open/{module_id}?profile={profile_id}")
    };
    let safe_base = sanitize_suggested_name(
        &if safe_mode {
            format!("paltaforma-{module_id}-{profile_id}-seguro")
        } else {
            format!("paltaforma-{module_id}-{profile_id}")
        },
        "paltaforma-app",
    );

    #[cfg(target_os = "windows")]
    let (file_name, content) = {
        let resolved_icon = icon_path.and_then(|p| {
            let png = std::fs::read(p).ok()?;
            let ico_bytes = build_ico_from_png(&png).ok()?;
            let ico_dest = target_dir.join(format!("{safe_base}.ico"));
            write_file_atomic(&ico_dest, &ico_bytes).ok()?;
            Some(ico_dest)
        });
        let icon_line = resolved_icon
            .as_deref()
            .or(icon_path)
            .map(|p| format!("IconFile={}\r\nIconIndex=0\r\n", p.display()))
            .unwrap_or_default();
        (
            format!("{safe_base}.url"),
            format!("[InternetShortcut]\r\nURL={uri}\r\n{icon_line}"),
        )
    };

    #[cfg(target_os = "macos")]
    let (file_name, content) = {
        if let Some(p) = icon_path {
            if let Ok(png) = std::fs::read(p) {
                if let Ok(icns_bytes) = build_icns_from_png(&png) {
                    let icns_dest = target_dir.join(format!("{safe_base}.icns"));
                    let _ = write_file_atomic(&icns_dest, &icns_bytes);
                }
            }
        }
        (
            format!("{safe_base}.command"),
            format!("#!/bin/sh\nopen \"{uri}\"\n"),
        )
    };

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let (file_name, content) = {
        let exec_path = std::env::var("APPIMAGE")
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(|| {
                std::env::current_exe()
                    .ok()
                    .map(|p| p.to_string_lossy().to_string())
            })
            .unwrap_or_else(|| "paltaforma".to_string());
        let label = if safe_mode {
            format!("{module_name} ({profile_label} · Modo seguro)")
        } else {
            format!("{module_name} ({profile_label})")
        };
        let icon_line = icon_path
            .map(|p| format!("Icon={}\n", p.display()))
            .unwrap_or_default();
        (
            format!("{safe_base}.desktop"),
            format!(
                "[Desktop Entry]\n\
                 Type=Application\n\
                 Name={label}\n\
                 Exec=\"{exec_path}\" \"{uri}\"\n\
                 {icon_line}\
                 Terminal=false\n\
                 Categories=Utility;\n"
            ),
        )
    };

    let dest = target_dir.join(file_name);
    write_file_atomic(&dest, content.as_bytes())?;
    Ok(dest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn parses_valid_paltaforma_uris_and_marks_tainted() {
        let parsed = parse_paltaforma_uri(
            "paltaforma://open/org.ejemplo.estudio-facturacion?profile=trabajo&action=buscar_fts5&termino=luz",
        )
        .unwrap();
        assert_eq!(parsed.module_id, "org.ejemplo.estudio-facturacion");
        assert_eq!(parsed.profile_id, "trabajo");
        assert_eq!(parsed.action.as_deref(), Some("buscar_fts5"));
        assert_eq!(
            parsed.params.get("termino").map(String::as_str),
            Some("luz")
        );
        assert!(parsed.tainted);

        assert!(parse_paltaforma_uri("https://evil.com/open/org.a").is_err());
        assert!(parse_paltaforma_uri("paltaforma://exec/org.a").is_err());
        assert!(parse_paltaforma_uri("paltaforma://open/..evil").is_err());
        assert!(parse_paltaforma_uri("paltaforma://open/org.a?profile=../etc").is_err());
    }

    #[test]
    fn creates_desktop_shortcut_file() {
        let dir = tempdir().unwrap();
        let icon = dir.path().join("icon.png");
        let path = create_app_shortcut(
            dir.path(),
            "org.ejemplo.gestor-gastos",
            "Gestor de Gastos",
            "default",
            "Principal",
            Some(&icon),
        )
        .unwrap();
        assert!(path.is_file());
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("paltaforma://open/org.ejemplo.gestor-gastos?profile=default"));
        #[cfg(not(target_os = "macos"))]
        assert!(text.contains("icon.png"));

        // Fase 5 #209: Safe-mode desktop shortcut & URI parsing
        let safe_path = create_app_shortcut_with_mode(
            dir.path(),
            "org.ejemplo.gestor-gastos",
            "Gestor de Gastos",
            "default",
            "Principal",
            None,
            true,
        )
        .unwrap();
        let safe_txt = std::fs::read_to_string(&safe_path).unwrap();
        assert!(safe_txt.contains("&safe=1"));
        let parsed = parse_paltaforma_uri(
            "paltaforma://open/org.ejemplo.gestor-gastos?profile=default&safe=1",
        )
        .unwrap();
        assert!(parsed.safe_mode);
    }

    #[test]
    fn builds_valid_ico_and_icns_containers_from_png() {
        let mut fake_png = Vec::new();
        fake_png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        fake_png.extend_from_slice(&13u32.to_be_bytes());
        fake_png.extend_from_slice(b"IHDR");
        fake_png.extend_from_slice(&256u32.to_be_bytes()); // width
        fake_png.extend_from_slice(&256u32.to_be_bytes()); // height
        fake_png.extend_from_slice(&[8, 6, 0, 0, 0]);

        let ico = build_ico_from_png(&fake_png).unwrap();
        assert_eq!(&ico[0..4], &[0, 0, 1, 0]); // ICONDIR type=ICO
        assert_eq!(ico[6], 0); // 256px encoded as 0 in ICONDIRENTRY
        assert_eq!(&ico[22..30], b"\x89PNG\r\n\x1a\n");

        let icns = build_icns_from_png(&fake_png).unwrap();
        assert_eq!(&icns[0..4], b"icns");
        assert_eq!(&icns[8..12], b"ic08"); // 256x256 OSType
        assert_eq!(&icns[16..24], b"\x89PNG\r\n\x1a\n");
        assert!(build_icns_from_png(b"not-a-png").is_err());
    }
}
