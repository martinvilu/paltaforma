//! Bandeja del sistema (System Tray) y recuperación de ventana principal.

use crate::backup::list_backup_history;
use crate::config::GlobalSettings;
use crate::HostState;
use serde_json::json;
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

pub(crate) fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

/// Fase 12 #560: Localized System Tray menu labels synced with host `locale` (`es-AR`, `es-ES`, `en`, `pt-BR`).
pub(crate) struct TrayLabels {
    pub show: &'static str,
    pub palette: &'static str,
    pub quick_capture: &'static str,
    pub lock: &'static str,
    pub dnd_on: &'static str,
    pub dnd_off: &'static str,
    pub offline_on: &'static str,
    pub offline_off: &'static str,
    pub close_all: &'static str,
    pub quit: &'static str,
}

pub(crate) fn tray_labels_for_locale(locale: &str) -> TrayLabels {
    match locale.to_ascii_lowercase().as_str() {
        "en" | "en-us" | "en-gb" => TrayLabels {
            show: "Show paltaforma",
            palette: "Quick Palette (Ctrl+K)",
            quick_capture: "Quick Capture (favorite app)",
            lock: "Lock Screen (Ctrl+L)",
            dnd_on: "Disable Do Not Disturb",
            dnd_off: "Do Not Disturb (mute notices)",
            offline_on: "Network: Offline (click to reconnect)",
            offline_off: "Network: Online (enable offline mode)",
            close_all: "Close all warm instances",
            quit: "Quit",
        },
        "pt" | "pt-br" => TrayLabels {
            show: "Mostrar paltaforma",
            palette: "Paleta rápida (Ctrl+K)",
            quick_capture: "Captura rápida (app favorito)",
            lock: "Bloquear tela (Ctrl+L)",
            dnd_on: "Desativar Não perturbe",
            dnd_off: "Modo Não perturbe (silenciar avisos)",
            offline_on: "Rede: Offline (clique para reconectar)",
            offline_off: "Rede: Online (ativar modo offline)",
            close_all: "Fechar todas as instâncias ativas",
            quit: "Sair",
        },
        _ => TrayLabels {
            show: "Mostrar paltaforma",
            palette: "Paleta rápida (Ctrl+K)",
            quick_capture: "Captura rápida (app favorita)",
            lock: "Bloquear pantalla (Ctrl+L)",
            dnd_on: "Desactivar No molestar",
            dnd_off: "Modo No molestar (silenciar avisos)",
            offline_on: "Red: Offline (clic para reconectar)",
            offline_off: "Red: Conectado (activar modo offline)",
            close_all: "Cerrar todas las instancias tibias",
            quit: "Salir",
        },
    }
}

/// Fase 11 #510 (H2 Real-world language): Human-readable status summary for the System Tray menu.
pub(crate) fn format_tray_status_summary(
    active_apps: usize,
    offline: bool,
    last_backup_iso: Option<&str>,
) -> String {
    let apps_part = match active_apps {
        0 => "Sin apps abiertas".to_string(),
        1 => "1 app abierta".to_string(),
        n => format!("{n} apps abiertas"),
    };
    let net_part = if offline {
        "Sin conexión"
    } else {
        "En línea"
    };
    let backup_part = match last_backup_iso {
        Some(ts) if ts.len() >= 10 => {
            let date_part = &ts[..10];
            let time_part = ts.get(11..16).unwrap_or("");
            if time_part.is_empty() {
                format!("Último respaldo {date_part}")
            } else {
                format!("Último respaldo {date_part} {time_part}")
            }
        }
        _ => "Sin respaldo reciente".to_string(),
    };
    format!("{apps_part} · {net_part} · {backup_part}")
}

pub(crate) fn build_tray_menu(app: &AppHandle) -> Option<tauri::menu::Menu<tauri::Wry>> {
    let mut builder = MenuBuilder::new(app);
    // Fase 11 #510: Verbalized plain-language system status at the top of the tray menu
    if let Some(state) = app.try_state::<HostState>() {
        let active = state.broker.list_active_instances();
        let active_count = active.len();
        let offline = state.broker.is_offline_mode();
        let settings = GlobalSettings::load_or_default(&state.broker.paths.settings_path());
        let mut latest_backup: Option<String> = None;
        for (mod_id, pid, _) in active.iter() {
            if let Ok(entries) = list_backup_history(&state.broker.paths, mod_id, pid) {
                if let Some(first) = entries.first() {
                    if latest_backup
                        .as_deref()
                        .map(|cur| first.timestamp.as_str() > cur)
                        .unwrap_or(true)
                    {
                        latest_backup = Some(first.timestamp.clone());
                    }
                }
            }
        }
        if latest_backup.is_none() {
            for rec in settings.recent_sessions.iter().take(5) {
                if let Ok(entries) =
                    list_backup_history(&state.broker.paths, &rec.module_id, &rec.profile_id)
                {
                    if let Some(first) = entries.first() {
                        if latest_backup
                            .as_deref()
                            .map(|cur| first.timestamp.as_str() > cur)
                            .unwrap_or(true)
                        {
                            latest_backup = Some(first.timestamp.clone());
                        }
                    }
                }
            }
        }
        let summary_text =
            format_tray_status_summary(active_count, offline, latest_backup.as_deref());
        if let Ok(status_item) = MenuItemBuilder::with_id("tray_status_summary", summary_text)
            .enabled(false)
            .build(app)
        {
            builder = builder.item(&status_item);
            if let Ok(sep) = PredefinedMenuItem::separator(app) {
                builder = builder.item(&sep);
            }
        }
    }
    let active_locale = app
        .try_state::<HostState>()
        .map(|st| GlobalSettings::load_or_default(&st.broker.paths.settings_path()).locale)
        .unwrap_or_else(|| "es-AR".to_string());
    let lbls = tray_labels_for_locale(&active_locale);

    let show_item = MenuItemBuilder::with_id("show", lbls.show)
        .build(app)
        .ok()?;
    let palette_item = MenuItemBuilder::with_id("palette", lbls.palette)
        .build(app)
        .ok()?;
    // Fase 10 #458: Quick capture shortcut from System Tray to favorite app's primary capture view
    let quick_cap_item = MenuItemBuilder::with_id("quick_capture", lbls.quick_capture)
        .build(app)
        .ok()?;
    // Fase 5 #208: Quick privacy lock directly from the System Tray menu
    let lock_item = MenuItemBuilder::with_id("lock_screen", lbls.lock)
        .build(app)
        .ok()?;
    // Fase 6 #260: Do Not Disturb toggle directly from System Tray
    let dnd_active = app
        .try_state::<HostState>()
        .map(|st| GlobalSettings::load_or_default(&st.broker.paths.settings_path()).do_not_disturb)
        .unwrap_or(false);
    let dnd_label = if dnd_active {
        lbls.dnd_on
    } else {
        lbls.dnd_off
    };
    let dnd_item = MenuItemBuilder::with_id("toggle_dnd", dnd_label)
        .build(app)
        .ok()?;
    // Fase 7 #310: Network & offline status summary + toggle directly from System Tray
    let offline_active = app
        .try_state::<HostState>()
        .map(|st| st.broker.is_offline_mode())
        .unwrap_or(false);
    let offline_label = if offline_active {
        lbls.offline_on
    } else {
        lbls.offline_off
    };
    let offline_item = MenuItemBuilder::with_id("toggle_offline", offline_label)
        .build(app)
        .ok()?;
    builder = builder
        .item(&show_item)
        .item(&palette_item)
        .item(&quick_cap_item)
        .item(&lock_item)
        .item(&dnd_item)
        .item(&offline_item);

    // Fase 9 #408: Discreetly surface available host update in the System Tray menu
    if let Some(state) = app.try_state::<HostState>() {
        if let Some(ver) = state
            .tray_update_version
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        {
            if let Ok(upd_item) = MenuItemBuilder::with_id(
                "host_update_info",
                format!("Actualización disponible: paltaforma v{ver}"),
            )
            .build(app)
            {
                builder = builder.item(&upd_item);
            }
        }
    }

    // QoL #16, Fase 2 #60 & #91: Dynamic list of active app instances + Recent sessions in System Tray
    if let Some(state) = app.try_state::<HostState>() {
        let active = state.broker.list_active_instances();
        if !active.is_empty() {
            if let Ok(sep) = PredefinedMenuItem::separator(app) {
                builder = builder.item(&sep);
            }
            for (mod_id, pid, plabel) in active.into_iter().take(8) {
                let item_id = format!("open::{mod_id}::{pid}");
                let label = format!("Activa: {mod_id} ({plabel})");
                if let Ok(mi) = MenuItemBuilder::with_id(item_id, label).build(app) {
                    builder = builder.item(&mi);
                }
            }
            if let Ok(close_all) = MenuItemBuilder::with_id("close_all", lbls.close_all).build(app)
            {
                builder = builder.item(&close_all);
            }
        }

        // Fase 2 #60: Recent sessions submenu/items in tray
        let settings = GlobalSettings::load_or_default(&state.broker.paths.settings_path());
        if !settings.recent_sessions.is_empty() {
            if let Ok(sep) = PredefinedMenuItem::separator(app) {
                builder = builder.item(&sep);
            }
            for rec in settings.recent_sessions.iter().take(5) {
                let item_id = format!("recent::{}::{}", rec.module_id, rec.profile_id);
                let label = format!("Reciente: {} ({})", rec.module_id, rec.profile_id);
                if let Ok(mi) = MenuItemBuilder::with_id(item_id, label).build(app) {
                    builder = builder.item(&mi);
                }
            }
        }
    }

    if let Ok(sep) = PredefinedMenuItem::separator(app) {
        builder = builder.item(&sep);
    }
    let quit_item = MenuItemBuilder::with_id("quit", lbls.quit)
        .build(app)
        .ok()?;
    builder = builder.item(&quit_item);
    builder.build().ok()
}

pub(crate) fn rebuild_tray_menu(app: &AppHandle) {
    if let (Some(tray), Some(menu)) = (app.tray_by_id("main-tray"), build_tray_menu(app)) {
        let _ = tray.set_menu(Some(menu));
        // Fase 2 #91: Show warm worker count in tray tooltip
        if let Some(state) = app.try_state::<HostState>() {
            let active_count = state.broker.list_active_instances().len();
            let s = GlobalSettings::load_or_default(&state.broker.paths.settings_path());
            // Fase 5 #210: Clearly flag (Offline) in tray tooltip when global offline mode is active
            let offline_tag = if state.broker.is_offline_mode() {
                " (Offline)"
            } else {
                ""
            };
            let dnd_tag = if s.do_not_disturb {
                " (Silenciado)"
            } else {
                ""
            };
            let tip = format!(
                "paltaforma{offline_tag}{dnd_tag} · Workers tibios: {}/{}",
                active_count, s.max_warm_workers
            );
            let _ = tray.set_tooltip(Some(&tip));
        }
    }
}

pub(crate) fn setup_system_tray(app: &AppHandle) {
    let Some(menu) = build_tray_menu(app) else {
        return;
    };

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("paltaforma")
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "show" | "host_update_info" => focus_main_window(app),
                "palette" => {
                    focus_main_window(app);
                    let _ = app.emit("paltaforma://open-palette", json!({}));
                }
                "quick_capture" => {
                    focus_main_window(app);
                    let _ = app.emit("paltaforma://tray-quick-capture", json!({}));
                }
                "lock_screen" => {
                    let _ = app.emit("paltaforma://lock-screen", json!({}));
                }
                "toggle_dnd" => {
                    if let Some(st) = app.try_state::<HostState>() {
                        let spath = st.broker.paths.settings_path();
                        let mut gs = GlobalSettings::load_or_default(&spath);
                        gs.do_not_disturb = !gs.do_not_disturb;
                        let next = gs.do_not_disturb;
                        let _ = gs.save(&spath);
                        rebuild_tray_menu(app);
                        let _ = app.emit("paltaforma://dnd-changed", json!({ "enabled": next }));
                    }
                }
                "toggle_offline" => {
                    if let Some(st) = app.try_state::<HostState>() {
                        let next = !st.broker.is_offline_mode();
                        st.broker.set_offline_mode(next);
                        let spath = st.broker.paths.settings_path();
                        let mut gs = GlobalSettings::load_or_default(&spath);
                        gs.offline_mode = next;
                        let _ = gs.save(&spath);
                        rebuild_tray_menu(app);
                        let _ =
                            app.emit("paltaforma://offline-changed", json!({ "offline": next }));
                    }
                }
                "close_all" => {
                    let _ = app.emit("paltaforma://tray-close-all", json!({}));
                }
                "quit" => {
                    if let Some(st) = app.try_state::<HostState>() {
                        let _ = std::fs::remove_file(st.broker.paths.crash_sentinel_path());
                        // Fase 5 #234: Purge temporary print/export PDFs on clean exit
                        st.broker.paths.clear_temp_files();
                    }
                    app.exit(0);
                }
                other if other.starts_with("open::") || other.starts_with("recent::") => {
                    let parts: Vec<&str> = other.splitn(3, "::").collect();
                    if parts.len() == 3 {
                        focus_main_window(app);
                        let _ = app.emit(
                            "paltaforma://tray-open-app",
                            json!({ "module_id": parts[1], "profile_id": parts[2] }),
                        );
                    }
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let _ = builder.build(app);
}

#[cfg(test)]
mod tests {
    use super::{format_tray_status_summary, tray_labels_for_locale};

    #[test]
    fn tray_status_summary_uses_plain_rioplatense_labels() {
        assert_eq!(
            format_tray_status_summary(2, true, Some("2026-12-25T14:20:00Z")),
            "2 apps abiertas · Sin conexión · Último respaldo 2026-12-25 14:20"
        );
        assert_eq!(
            format_tray_status_summary(0, false, None),
            "Sin apps abiertas · En línea · Sin respaldo reciente"
        );
    }

    #[test]
    fn tray_labels_sync_with_locale() {
        assert_eq!(tray_labels_for_locale("en").show, "Show paltaforma");
        assert_eq!(
            tray_labels_for_locale("pt-BR").lock,
            "Bloquear tela (Ctrl+L)"
        );
        assert_eq!(tray_labels_for_locale("es-AR").quit, "Salir");
    }
}
