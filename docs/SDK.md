# Referencia del SDK `host` (`paltaforma`)

> Documento generado automáticamente desde [`sdk/host.pyi`](../sdk/host.pyi) con `python3 scripts/paltaforma-cli.py sdk-docs`.
> No edites las firmas a mano: actualizá `sdk/host.pyi` y volvé a regenerar.

## Índice de espacios de nombres

| Espacio | Acceso en Python | Métodos disponibles |
| --- | --- | --- |
| SQLite | `host.sqlite(alias)` | 5 |
| `reports` | `host.reports` | 4 |
| `net` | `host.net` | 4 |
| `files` | `host.files` | 22 |
| `sidecar` | `host.sidecar` | 1 |
| `exchange` | `host.exchange` | 4 |
| `ui` | `host.ui` | 2 |
| `app` | `host.app` | 3 |

## Funciones de nivel superior

- `def sqlite(alias: str) -> _SqliteAlias`

## `host.sqlite(alias)`

- `async def query(sql: str, args: list[Any] | None = None, max_rows: int | None = None) -> QueryResult`
- `async def execute(sql: str, args: list[Any] | None = None) -> ExecuteResult`
- `async def transaction(statements: list[StatementSpec]) -> dict[str, Any]`
- `async def migrate(target_version: int, migrations: list[MigrationSpec]) -> MigrateResult`
- `async def export_file(format: Literal['sqlite', 'csv'], table: str | None = None) -> ExportFileResult`

## `host.reports`

- `async def export_pdf(template: str, data: dict[str, Any], suggested_name: str, options: dict[str, Any] | None = None) -> dict[str, Any]`
- `async def export_batch(template: str, items: list[dict[str, Any]], suggested_name: str, options: dict[str, Any] | None = None) -> dict[str, Any]`
- `async def preview(template: str, data: dict[str, Any], options: dict[str, Any] | None = None, page_range: tuple[int, int] | list[int] | None = None) -> dict[str, Any]`
- `async def from_sqlite(template: str, db: str, queries: dict[str, dict[str, Any]], extra_data: dict[str, Any] | None = None, output: Literal['preview', 'export_pdf'] = 'preview', suggested_name: str = 'informe.pdf', options: dict[str, Any] | None = None, page_range: tuple[int, int] | list[int] | None = None) -> dict[str, Any]`

## `host.net`

- `async def request(method: str, url: str, headers: dict[str, str] | None = None, query: dict[str, str] | None = None, body: Any = None, response_type: Literal['json', 'text'] = 'json', timeout_ms: int | None = None, auth_profile: str | None = None, cache_mode: Literal['default', 'prefer_cache_offline', 'no_cache'] = 'default', retryable: bool = False, retry_tag: str | None = None) -> dict[str, Any]`
- `async def get(url: str, **kwargs: Any) -> dict[str, Any]`
- `async def post(url: str, **kwargs: Any) -> dict[str, Any]`
- `async def download_and_save(url: str, suggested_name: str, headers: dict[str, str] | None = None, timeout_ms: int | None = None, auth_profile: str | None = None) -> dict[str, Any]`

## `host.files`

- `async def pick_open(extensions: list[str] | None = None, multiple: bool = False, title: str | None = None, max_bytes: int | None = None) -> dict[str, Any]`
- `async def pick_save(suggested_name: str, extensions: list[str] | None = None, title: str | None = None, max_bytes: int | None = None) -> dict[str, Any]`
- `async def stat(file_handle: str) -> dict[str, Any]`
- `async def read_text(file_handle: str, offset: int = 0, max_bytes: int | None = None, encoding: Literal['auto', 'utf-8', 'windows-1252', 'latin1'] = 'auto') -> dict[str, Any]`
- `async def preview_csv(file_handle: str) -> dict[str, Any]`
- `async def preview_xlsx(file_handle: str) -> dict[str, Any]`
- `async def preview_zip(file_handle: str) -> dict[str, Any]`
- `async def read_bytes(file_handle: str, offset: int = 0, length: int | None = None) -> dict[str, Any]`
- `async def write_text(write_handle: str, text: str, offset: int | None = None) -> dict[str, Any]`
- `async def write_bytes(write_handle: str, data: bytes, offset: int | None = None) -> dict[str, Any]`
- `async def commit_save(write_handle: str) -> dict[str, Any]`
- `async def private_put(key: str, data: str | bytes) -> dict[str, Any]`
- `async def private_get(key: str, as_text: bool = False) -> str | bytes`
- `async def private_delete(key: str) -> dict[str, Any]`
- `async def copy_to_profile_asset(file_handle: str, asset_slot: str) -> dict[str, Any]`
- `async def pick_folder(title: str | None = None) -> dict[str, Any]`
- `async def folder_list_granted() -> dict[str, Any]`
- `async def folder_list(folder_id: str, subpath: str | None = None) -> dict[str, Any]`
- `async def folder_read_text(folder_id: str, rel_path: str, offset: int = 0, max_bytes: int | None = None) -> dict[str, Any]`
- `async def folder_write_text(folder_id: str, rel_path: str, text: str) -> dict[str, Any]`
- `async def folder_revoke(folder_id: str) -> dict[str, Any]`
- `async def release(file_handle: str) -> dict[str, Any]`

## `host.sidecar`

- `async def call(sidecar: str, method: str, params: dict[str, Any] | None = None, timeout_ms: int | None = None) -> dict[str, Any]`

## `host.exchange`

- `async def list_linked_feeds(schema: str | None = None) -> dict[str, list[ExchangeFeedInfo]]`
- `async def describe_feed(link_id: str) -> dict[str, Any]`
- `async def query_feed(link_id: str, filters: list[ExchangeFilterClause] | None = None, search: str | None = None, order_by: str | None = None, order_dir: Literal['asc', 'desc'] | None = None, limit: int | None = None, offset: int | None = None) -> ExchangeQueryResult`
- `async def request_link(schema: str, reason: str | None = None) -> dict[str, Any]`

## `host.ui`

- `async def progress(fraction: float, message: str) -> dict[str, Any]`
- `async def notify(level: Literal['info', 'success', 'warning', 'error'], message: str) -> dict[str, Any]`

## `host.app`

- `async def profile_name() -> dict[str, str]`
- `async def settings_get(key: str, default: Any = None) -> Any`
- `async def settings_set(key: str, value: Any) -> dict[str, Any]`

## Tipos de respuesta (`TypedDict`)

### `QueryResult`

- `columns: list[str]`
- `rows: list[list[Any]]`
- `truncated: bool`

### `ExecuteResult`

- `changes: int`
- `last_insert_rowid: int`

### `MigrationSpec`

- `version: int`
- `sql: str`

### `MigrateResult`

- `applied_versions: list[int]`
- `current_version: int`

### `ExportFileResult`

- `exported: bool`
- `cancelled: bool`

### `StatementSpec`

- `sql: str`
- `args: list[Any]`

### `ExchangeFilterClause`

- `field: str`
- `op: Literal['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'in']`
- `value: Any`

### `ExchangeFeedInfo`

- `link_id: str`
- `schema: str`
- `label: str`
- `status: Literal['active', 'paused']`
- `columns: list[str]`
- `filterable_fields: list[str]`
- `searchable_fields: list[str]`
- `max_rows: int`

### `ExchangeQueryResult`

- `columns: list[str]`
- `rows: list[list[Any]]`
- `truncated: bool`
- `total_returned: int`
- `next_offset: int | None`

## Manejo de errores (`host.HostError`)

Todas las llamadas a capacidades nativas rechazan con `host.HostError(code, message, recoverable, details)` cuando ocurre un fallo de permisos, cuota, validación o red.
