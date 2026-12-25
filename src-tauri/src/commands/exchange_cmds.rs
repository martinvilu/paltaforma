//! Comandos Tauri del Shell para intercambio mediado entre aplicaciones (`native.exchange` — Fase 4, SPEC.md §12.5).

use crate::error::HostError;
use crate::logger::log_event;
use crate::plugins::exchange::{
    clear_exchange_audit, list_all_links_enriched, list_providers_for_schema, read_exchange_audit,
    ExchangeAuditEntry, ExchangeLinkRecord, ExchangeLinkStatus, ExchangeLinkSummary,
    ExchangeLinksStore, ExchangeProviderCandidate,
};
use crate::HostState;
use tauri::State;

#[tauri::command]
pub fn exchange_list_providers_for_schema(
    state: State<'_, HostState>,
    schema: String,
    target_module_id: String,
    target_profile_id: String,
) -> Result<Vec<ExchangeProviderCandidate>, HostError> {
    list_providers_for_schema(
        &state.broker.paths,
        &schema,
        &target_module_id,
        &target_profile_id,
    )
}

#[tauri::command]
pub fn exchange_list_links(
    state: State<'_, HostState>,
) -> Result<Vec<ExchangeLinkSummary>, HostError> {
    list_all_links_enriched(&state.broker.paths)
}

#[tauri::command]
pub fn exchange_create_link(
    state: State<'_, HostState>,
    source_module_id: String,
    source_profile_id: String,
    feed_id: String,
    target_module_id: String,
    target_profile_id: String,
    acknowledge_local_to_net: bool,
) -> Result<ExchangeLinkRecord, HostError> {
    let created = ExchangeLinksStore::create_link(
        &state.broker.paths,
        &source_module_id,
        &source_profile_id,
        &feed_id,
        &target_module_id,
        &target_profile_id,
        acknowledge_local_to_net,
    )?;
    log_event(
        &state.broker.paths,
        "info",
        "exchange",
        &format!(
            "Vínculo creado: {} ({}) [{}] -> {} ({})",
            source_module_id, source_profile_id, feed_id, target_module_id, target_profile_id
        ),
    );
    Ok(created)
}

#[tauri::command]
pub fn exchange_set_link_status(
    state: State<'_, HostState>,
    link_id: String,
    status: ExchangeLinkStatus,
) -> Result<ExchangeLinkRecord, HostError> {
    ExchangeLinksStore::set_link_status(&state.broker.paths, &link_id, status)
}

#[tauri::command]
pub fn exchange_revoke_link(
    state: State<'_, HostState>,
    link_id: String,
) -> Result<bool, HostError> {
    let removed = ExchangeLinksStore::revoke_link(&state.broker.paths, &link_id)?;
    if removed {
        log_event(
            &state.broker.paths,
            "info",
            "exchange",
            &format!("Vínculo revocado: {link_id}"),
        );
    }
    Ok(removed)
}

#[tauri::command]
pub fn exchange_get_audit(
    state: State<'_, HostState>,
    limit: Option<usize>,
) -> Result<Vec<ExchangeAuditEntry>, HostError> {
    read_exchange_audit(&state.broker.paths, limit.unwrap_or(100))
}

#[tauri::command]
pub fn exchange_clear_audit(state: State<'_, HostState>) -> Result<(), HostError> {
    clear_exchange_audit(&state.broker.paths)
}
