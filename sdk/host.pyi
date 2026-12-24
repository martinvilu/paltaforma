"""
Definiciones de tipos (PEP 484) para el SDK `host` de paltaforma (QoL #95).
Agregá `sdk/` a `python.analysis.extraPaths` en VS Code / Pyright para autocompletado completo.
"""

from typing import Any, Literal, TypedDict

class HostError(Exception):
    code: str
    message: str
    recoverable: bool
    details: Any
    def __init__(self, code: str, message: str, recoverable: bool = False, details: Any = None) -> None: ...

class QueryResult(TypedDict):
    columns: list[str]
    rows: list[list[Any]]
    truncated: bool

class ExecuteResult(TypedDict):
    changes: int
    last_insert_rowid: int

class MigrationSpec(TypedDict):
    version: int
    sql: str

class MigrateResult(TypedDict):
    applied_versions: list[int]
    current_version: int

class ExportFileResult(TypedDict):
    exported: bool
    cancelled: bool

class StatementSpec(TypedDict, total=False):
    sql: str
    args: list[Any]

class _SqliteAlias:
    async def query(self, sql: str, args: list[Any] | None = None, max_rows: int | None = None) -> QueryResult: ...
    async def execute(self, sql: str, args: list[Any] | None = None) -> ExecuteResult: ...
    async def transaction(self, statements: list[StatementSpec]) -> dict[str, Any]: ...
    async def migrate(self, target_version: int, migrations: list[MigrationSpec]) -> MigrateResult: ...
    async def export_file(self, format: Literal["sqlite", "csv"], table: str | None = None) -> ExportFileResult: ...

class _Reports:
    async def export_pdf(
        self,
        template: str,
        data: dict[str, Any],
        suggested_name: str,
        options: dict[str, Any] | None = None,
    ) -> dict[str, Any]: ...
    async def export_batch(
        self,
        template: str,
        items: list[dict[str, Any]],
        suggested_name: str,
        options: dict[str, Any] | None = None,
    ) -> dict[str, Any]: ...
    async def preview(
        self,
        template: str,
        data: dict[str, Any],
        options: dict[str, Any] | None = None,
        page_range: tuple[int, int] | list[int] | None = None,
    ) -> dict[str, Any]: ...
    async def from_sqlite(
        self,
        template: str,
        db: str,
        queries: dict[str, dict[str, Any]],
        extra_data: dict[str, Any] | None = None,
        output: Literal["preview", "export_pdf"] = "preview",
        suggested_name: str = "informe.pdf",
        options: dict[str, Any] | None = None,
        page_range: tuple[int, int] | list[int] | None = None,
    ) -> dict[str, Any]: ...

class _Net:
    async def request(
        self,
        method: str,
        url: str,
        headers: dict[str, str] | None = None,
        query: dict[str, str] | None = None,
        body: Any = None,
        response_type: Literal["json", "text"] = "json",
        timeout_ms: int | None = None,
        auth_profile: str | None = None,
        cache_mode: Literal["default", "prefer_cache_offline", "no_cache"] = "default",
        retryable: bool = False,
        retry_tag: str | None = None,
    ) -> dict[str, Any]: ...
    async def get(self, url: str, **kwargs: Any) -> dict[str, Any]: ...
    async def post(self, url: str, **kwargs: Any) -> dict[str, Any]: ...
    async def download_and_save(
        self,
        url: str,
        suggested_name: str,
        headers: dict[str, str] | None = None,
        timeout_ms: int | None = None,
        auth_profile: str | None = None,
    ) -> dict[str, Any]: ...

class _Files:
    async def pick_open(
        self,
        extensions: list[str] | None = None,
        multiple: bool = False,
        title: str | None = None,
        max_bytes: int | None = None,
    ) -> dict[str, Any]: ...
    async def pick_save(
        self,
        suggested_name: str,
        extensions: list[str] | None = None,
        title: str | None = None,
        max_bytes: int | None = None,
    ) -> dict[str, Any]: ...
    async def stat(self, file_handle: str) -> dict[str, Any]: ...
    async def read_text(
        self,
        file_handle: str,
        offset: int = 0,
        max_bytes: int | None = None,
        encoding: Literal["auto", "utf-8", "windows-1252", "latin1"] = "auto",
    ) -> dict[str, Any]: ...
    async def preview_csv(self, file_handle: str) -> dict[str, Any]: ...
    async def preview_xlsx(self, file_handle: str) -> dict[str, Any]: ...
    async def preview_zip(self, file_handle: str) -> dict[str, Any]: ...
    async def read_bytes(self, file_handle: str, offset: int = 0, length: int | None = None) -> dict[str, Any]: ...
    async def write_text(self, write_handle: str, text: str, offset: int | None = None) -> dict[str, Any]: ...
    async def write_bytes(self, write_handle: str, data: bytes, offset: int | None = None) -> dict[str, Any]: ...
    async def commit_save(self, write_handle: str) -> dict[str, Any]: ...
    async def private_put(self, key: str, data: str | bytes) -> dict[str, Any]: ...
    async def private_get(self, key: str, as_text: bool = False) -> str | bytes: ...
    async def private_delete(self, key: str) -> dict[str, Any]: ...
    async def copy_to_profile_asset(self, file_handle: str, asset_slot: str) -> dict[str, Any]: ...
    async def pick_folder(self, title: str | None = None) -> dict[str, Any]: ...
    async def folder_list_granted(self) -> dict[str, Any]: ...
    async def folder_list(self, folder_id: str, subpath: str | None = None) -> dict[str, Any]: ...
    async def folder_read_text(self, folder_id: str, rel_path: str, offset: int = 0, max_bytes: int | None = None) -> dict[str, Any]: ...
    async def folder_write_text(self, folder_id: str, rel_path: str, text: str) -> dict[str, Any]: ...
    async def folder_revoke(self, folder_id: str) -> dict[str, Any]: ...
    async def release(self, file_handle: str) -> dict[str, Any]: ...

class _Sidecar:
    async def call(
        self,
        sidecar: str,
        method: str,
        params: dict[str, Any] | None = None,
        timeout_ms: int | None = None,
    ) -> dict[str, Any]: ...

class ExchangeFilterClause(TypedDict):
    field: str
    op: Literal["eq", "neq", "gt", "gte", "lt", "lte", "contains", "in"]
    value: Any

class ExchangeFeedInfo(TypedDict):
    link_id: str
    schema: str
    label: str
    status: Literal["active", "paused"]
    columns: list[str]
    filterable_fields: list[str]
    searchable_fields: list[str]
    max_rows: int

class ExchangeQueryResult(TypedDict):
    columns: list[str]
    rows: list[list[Any]]
    truncated: bool
    total_returned: int
    next_offset: int | None

class _Exchange:
    async def list_linked_feeds(self, schema: str | None = None) -> dict[str, list[ExchangeFeedInfo]]: ...
    async def describe_feed(self, link_id: str) -> dict[str, Any]: ...
    async def query_feed(
        self,
        link_id: str,
        filters: list[ExchangeFilterClause] | None = None,
        search: str | None = None,
        order_by: str | None = None,
        order_dir: Literal["asc", "desc"] | None = None,
        limit: int | None = None,
        offset: int | None = None,
    ) -> ExchangeQueryResult: ...
    async def request_link(self, schema: str, reason: str | None = None) -> dict[str, Any]: ...

class _Ui:
    async def progress(self, fraction: float, message: str) -> dict[str, Any]: ...
    async def notify(
        self,
        level: Literal["info", "success", "warning", "error"],
        message: str,
    ) -> dict[str, Any]: ...

class _App:
    async def profile_name(self) -> dict[str, str]: ...
    async def settings_get(self, key: str, default: Any = None) -> Any: ...
    async def settings_set(self, key: str, value: Any) -> dict[str, Any]: ...

def sqlite(alias: str) -> _SqliteAlias: ...

reports: _Reports
net: _Net
files: _Files
sidecar: _Sidecar
exchange: _Exchange
ui: _Ui
app: _App
