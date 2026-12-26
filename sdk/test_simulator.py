import asyncio
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "sdk"))

from host_simulator import install_simulator


class TestHostSimulatorAndCli(unittest.TestCase):
    def test_simulator_sqlite_files_net_and_reports(self):
        async def run():
            with install_simulator(profile_id="estudio", profile_label="Estudio") as sim:
                import host

                prof = await host.app.profile_name()
                self.assertEqual(prof["label"], "Estudio")

                db = host.sqlite("principal")
                await db.migrate(
                    1,
                    [{"version": 1, "sql": "CREATE TABLE items (id INTEGER PRIMARY KEY, nombre TEXT);"}],
                )
                await db.execute("INSERT INTO items (nombre) VALUES (?1)", ["Yerba"])
                q = await db.query("SELECT nombre FROM items")
                self.assertEqual(q["rows"], [["Yerba"]])

                # Simulated Windows-1252 CSV preview
                sim.register_fake_file("fh_csv", "ventas.csv", "Cliente;Total\nCafé;1500\n".encode("cp1252"))
                prev = await host.files.preview_csv("fh_csv")
                self.assertEqual(prev["delimiter"], ";")
                self.assertEqual(prev["detected_encoding"], "windows-1252")
                self.assertEqual(prev["rows"][0][0], "Café")

                # Private storage + mocked net
                await host.files.private_put("nota.txt", "hola")
                self.assertEqual(await host.files.private_get("nota.txt", as_text=True), "hola")

                sim.net_handler = lambda m, u, _kw: {"status": 200, "data": {"method": m, "url": u}}
                resp = await host.net.get("https://api.ejemplo.org/ping")
                self.assertEqual(resp["status"], 200)

                await host.reports.export_pdf("@platform/table:1.0", {"rows": []}, "demo.pdf")
                self.assertEqual(len(sim.exported_reports), 1)

                # Fase 3 #148: Persistent folders simulation
                picked = await host.files.pick_folder("Proyectos", read_only=False)
                fid = picked["folder_id"]
                await host.files.folder_write_text(fid, "notas.txt", "contenido local")
                listed = await host.files.folder_list(fid)
                self.assertEqual(listed["entries"][0]["path"], "notas.txt")
                read_back = await host.files.folder_read_text(fid, "notas.txt")
                self.assertEqual(read_back["text"], "contenido local")
                rev = await host.files.folder_revoke(fid)
                self.assertTrue(rev["revoked"])

        asyncio.run(run())

    def test_cli_new_check_and_docs_roundtrip(self):
        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"
        with tempfile.TemporaryDirectory() as tmp:
            mod_dir = Path(tmp) / "mi-modulo"
            r_new = subprocess.run(
                [sys.executable, str(cli), "new", "Mi Modulo", "--dir", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_new.returncode, 0, r_new.stderr)
            self.assertTrue((mod_dir / "module.toml").is_file())
            self.assertTrue((mod_dir / "assets" / "icon.png").is_file())

            r_check = subprocess.run(
                [sys.executable, str(cli), "check", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_check.returncode, 0, r_check.stderr)
            self.assertIn("OK", r_check.stdout)

            doc_out = Path(tmp) / "FICHA.md"
            r_docs = subprocess.run(
                [sys.executable, str(cli), "docs", str(mod_dir), "--out", str(doc_out)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_docs.returncode, 0, r_docs.stderr)
            content = doc_out.read_text(encoding="utf-8")
            self.assertIn("Ficha Técnica: Mi Modulo", content)
            self.assertIn("SQLite (`principal`)", content)

            # Fase 1 #46: Reproducible .palta packaging produces identical SHA-256
            pkg1 = Path(tmp) / "out1.palta"
            pkg2 = Path(tmp) / "out2.palta"
            r_pack1 = subprocess.run(
                [sys.executable, str(cli), "pack", str(mod_dir), "--out", str(pkg1)],
                capture_output=True,
                text=True,
                check=False,
            )
            r_pack2 = subprocess.run(
                [sys.executable, str(cli), "pack", str(mod_dir), "--out", str(pkg2)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_pack1.returncode, 0, r_pack1.stderr)
            self.assertEqual(r_pack2.returncode, 0, r_pack2.stderr)
            self.assertEqual(pkg1.read_bytes(), pkg2.read_bytes())

    def test_cli_new_templates_and_size_validation(self):
        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"
        with tempfile.TemporaryDirectory() as tmp:
            # Fase 1 #47: All templates generate valid modules passing check
            for tpl in ("basica", "reportes-typst", "iframe-sandbox"):
                d = Path(tmp) / f"app-{tpl}"
                r_new = subprocess.run(
                    [sys.executable, str(cli), "new", f"Demo {tpl}", "--template", tpl, "--dir", str(d)],
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(r_new.returncode, 0, r_new.stderr)
                r_chk = subprocess.run(
                    [sys.executable, str(cli), "check", str(d)],
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(r_chk.returncode, 0, r_chk.stderr)
                if tpl == "iframe-sandbox":
                    self.assertTrue((d / "ui" / "index.html").is_file())

            # Fase 1 #50: Uncompressed size limit warning (>80% of 50 MB)
            import importlib.util
            spec = importlib.util.spec_from_file_location("paltaforma_cli", cli)
            cli_mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(cli_mod)
            sample_dir = Path(tmp) / "app-basica"
            self.assertTrue((sample_dir / "pyrightconfig.json").is_file())  # Fase 3 #150
            orig_limit = cli_mod.MAX_PACKAGE_UNCOMPRESSED_BYTES
            try:
                cli_mod.MAX_PACKAGE_UNCOMPRESSED_BYTES = 100
                errs, _warns, _m = cli_mod.validate_module_dir(sample_dir)
                self.assertTrue(any("50 MB" in e for e in errs))
            finally:
                cli_mod.MAX_PACKAGE_UNCOMPRESSED_BYTES = orig_limit

            # Fase 2 #97 (`test`), #98 (`inspect`), Fase 3 #146 (`registry`) & #147 (permission coverage)
            r_test = subprocess.run(
                [sys.executable, str(cli), "test", str(sample_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_test.returncode, 0, r_test.stderr)

            pkg_dir = Path(tmp) / "dist"
            pkg_dir.mkdir()
            pkg_file = pkg_dir / "demo-basica.palta"
            r_pack = subprocess.run(
                [sys.executable, str(cli), "pack", str(sample_dir), "--out", str(pkg_file)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_pack.returncode, 0, r_pack.stderr)

            r_insp = subprocess.run(
                [sys.executable, str(cli), "inspect", str(pkg_file)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_insp.returncode, 0, r_insp.stderr)
            self.assertIn("SHA-256:", r_insp.stdout)

            reg_out = pkg_dir / "registry.json"
            r_reg = subprocess.run(
                [sys.executable, str(cli), "registry", str(pkg_dir), "--out", str(reg_out)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_reg.returncode, 0, r_reg.stderr)
            self.assertIn("demo-basica.palta", reg_out.read_text(encoding="utf-8"))

            # #147 Permission coverage warning when main.py calls host.net without [permissions.net]
            (sample_dir / "main.py").write_text(
                (sample_dir / "main.py").read_text(encoding="utf-8") + "\n# host.net.get('x')\n",
                encoding="utf-8",
            )
            _e, warns, _m = cli_mod.validate_module_dir(sample_dir)
            self.assertTrue(any("permissions.net" in w for w in warns))

    def test_simulator_exchange_and_cli_exchange_validation(self):
        async def run():
            with install_simulator(profile_id="estudio", profile_label="Estudio") as sim:
                import host

                sim.register_fake_feed(
                    link_id="lnk_clientes",
                    schema="palta.contact/v1",
                    label="Agenda (Principal)",
                    columns=["id", "display_name", "tax_id"],
                    rows=[
                        [1, "Acosta SRL", "30-11111111-1"],
                        [2, "Belgrano SA", "30-22222222-2"],
                        [3, "Córdoba Coop", "30-33333333-3"],
                    ],
                    filterable_fields=["display_name", "tax_id"],
                    searchable_fields=["display_name"],
                )
                sim.register_powerbox_choice("palta.contact/v1", "lnk_clientes")

                req_ok = await host.exchange.request_link("palta.contact/v1", reason="Facturar")
                self.assertEqual(req_ok, {"linked": True, "link_id": "lnk_clientes"})
                req_cancel = await host.exchange.request_link("palta.note/v1")
                self.assertEqual(req_cancel, {"linked": False})

                listed = await host.exchange.list_linked_feeds("palta.contact/v1")
                self.assertEqual(len(listed["feeds"]), 1)
                self.assertEqual(listed["feeds"][0]["label"], "Agenda (Principal)")

                desc = await host.exchange.describe_feed("lnk_clientes")
                self.assertEqual(desc["mode"], "sqlite_view")

                page = await host.exchange.query_feed(
                    "lnk_clientes",
                    filters=[{"field": "tax_id", "op": "eq", "value": "30-22222222-2"}],
                )
                self.assertEqual(page["total_returned"], 1)
                self.assertEqual(page["rows"][0][1], "Belgrano SA")

                page_sorted = await host.exchange.query_feed(
                    "lnk_clientes",
                    order_by="display_name",
                    order_dir="desc",
                    limit=2,
                    offset=0,
                )
                self.assertTrue(page_sorted["truncated"])
                self.assertEqual(page_sorted["next_offset"], 2)
                self.assertEqual(page_sorted["rows"][0][1], "Córdoba Coop")

                sim.register_fake_feed(
                    link_id="lnk_paused",
                    schema="palta.table/v1",
                    label="Pausada",
                    columns=["id"],
                    rows=[[1]],
                    status="paused",
                )
                with self.assertRaises(host.HostError) as ctx:
                    await host.exchange.query_feed("lnk_paused")
                self.assertEqual(ctx.exception.code, "E_LINK_PAUSED")

        asyncio.run(run())

        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"
        with tempfile.TemporaryDirectory() as tmp:
            mod_dir = Path(tmp) / "app-exchange"
            subprocess.run(
                [sys.executable, str(cli), "new", "App Exchange", "--dir", str(mod_dir)],
                capture_output=True,
                text=True,
                check=True,
            )
            toml_path = mod_dir / "module.toml"
            base_toml = toml_path.read_text(encoding="utf-8")

            # Valid provider + consumer manifest passes `paltaforma-cli.py check`
            valid_ex = (
                base_toml
                + '\n[permissions.exchange]\nconsumes = ["palta.contact/v1"]\nmax_links = 4\n'
                + '\n[exchange.feeds.movimientos]\nschema = "palta.transaction/v1"\nmode = "sqlite_view"\n'
                + 'db = "principal"\nview = "v_movimientos"\n'
                + 'columns = ["id", "date", "concept", "amount", "currency"]\n'
                + 'filterable_fields = ["currency"]\nsearchable_fields = ["concept"]\nmax_rows = 200\n'
            )
            toml_path.write_text(valid_ex, encoding="utf-8")
            r_ok = subprocess.run(
                [sys.executable, str(cli), "check", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_ok.returncode, 0, r_ok.stderr)

            # Missing required column for palta.transaction/v1 (`currency`) MUST fail check
            bad_ex = valid_ex.replace(
                'columns = ["id", "date", "concept", "amount", "currency"]',
                'columns = ["id", "date", "concept", "amount"]',
            ).replace('filterable_fields = ["currency"]', 'filterable_fields = []')
            toml_path.write_text(bad_ex, encoding="utf-8")
            r_bad = subprocess.run(
                [sys.executable, str(cli), "check", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertNotEqual(r_bad.returncode, 0)
            self.assertIn("currency", r_bad.stderr)

    def test_e2e_estudio_facturacion_consumes_gestor_gastos_feed(self):
        import importlib.util

        async def run():
            with install_simulator(profile_id="estudio", profile_label="Estudio") as sim:
                spec = importlib.util.spec_from_file_location(
                    "estudio_facturacion_main",
                    REPO_ROOT / "examples" / "estudio-facturacion" / "main.py",
                )
                app_mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(app_mod)
                await app_mod.init()

                # Before linking -> empty table with clear call to action
                empty = await app_mod.run_action("listar_gastos_vinculados", {})
                self.assertEqual(empty["type"], "table")
                self.assertEqual(empty["rows"], [])

                # Register simulated Gestor de Gastos feed matching v_exchange_gastos columns
                sim.register_fake_feed(
                    link_id="lnk_gastos_1",
                    schema="palta.transaction/v1",
                    label="Gestor de Gastos (Principal)",
                    columns=["id", "date", "concept", "amount", "currency", "category"],
                    rows=[
                        [1, "2026-12-20", "Internet oficina", 45000.0, "ARS", "Servicios"],
                        [2, "2026-12-22", "Café molido", 18500.0, "ARS", "Insumos"],
                    ],
                    filterable_fields=["category", "date", "currency"],
                    searchable_fields=["concept", "category"],
                )
                sim.register_powerbox_choice("palta.transaction/v1", "lnk_gastos_1")

                conn_res = await app_mod.run_action("conectar_gastos", {})
                self.assertEqual(conn_res["level"], "success")
                self.assertIn("gastos_vinculados", conn_res["refresh_views"])

                listed = await app_mod.run_action("listar_gastos_vinculados", {})
                self.assertEqual(len(listed["rows"]), 2)
                self.assertEqual(listed["rows"][0][2], "Café molido")
                self.assertEqual(listed["rows"][1][2], "Internet oficina")

                summary = await app_mod.run_action("resumen_gastos_vinculados", {})
                self.assertEqual(summary["type"], "key_value")
                self.assertIn("63,500.00", summary["items"][0]["value"])

        asyncio.run(run())

    def test_fase4_dx_cli_preview_seed_linter_fixture_and_sdk_docs(self):
        import io
        import sqlite3
        import zipfile

        from host_simulator import palta_host

        # #181 & #199: palta_host fixture + preview_xlsx in host_simulator
        async def run_sim():
            gen = palta_host()
            sim = next(gen)
            try:
                import host
                buf = io.BytesIO()
                with zipfile.ZipFile(buf, "w") as zf:
                    zf.writestr("xl/workbook.xml", '<workbook><sheets><sheet name="Hoja1" sheetId="1"/></sheets></workbook>')
                    zf.writestr("xl/sharedStrings.xml", "<sst><si><t>Rubro</t></si><si><t>Café</t></si></sst>")
                    zf.writestr(
                        "xl/worksheets/sheet1.xml",
                        '<worksheet><sheetData><row r="1"><c t="s"><v>0</v></c></row><row r="2"><c t="s"><v>1</v></c></row></sheetData></worksheet>',
                    )
                sim.register_fake_file("fh_xlsx", "datos.xlsx", buf.getvalue())
                prev = await host.files.preview_xlsx("fh_xlsx")
                self.assertEqual(prev["sheets"][0]["name"], "Hoja1")
                self.assertEqual(prev["sheets"][0]["headers"], ["Rubro"])
                self.assertEqual(prev["sheets"][0]["rows"], [["Café"]])
            finally:
                try:
                    next(gen)
                except StopIteration:
                    pass

        asyncio.run(run_sim())

        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"
        with tempfile.TemporaryDirectory() as tmp:
            mod_dir = Path(tmp) / "app-dx"
            subprocess.run(
                [sys.executable, str(cli), "new", "App DX", "--dir", str(mod_dir)],
                capture_output=True,
                text=True,
                check=True,
            )

            # #196: preview-schema generates interactive HTML
            html_out = Path(tmp) / "preview.html"
            r_prev = subprocess.run(
                [sys.executable, str(cli), "preview-schema", str(mod_dir), "--out", str(html_out)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_prev.returncode, 0, r_prev.stderr)
            html_txt = html_out.read_text(encoding="utf-8")
            self.assertIn("Simulador de esquema UI", html_txt)
            self.assertIn("Nueva nota", html_txt)

            # #197: seed populates 500 realistic SQLite rows
            db_path = Path(tmp) / "demo.sqlite"
            r_seed = subprocess.run(
                [sys.executable, str(cli), "seed", str(db_path), "--rows", "500"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_seed.returncode, 0, r_seed.stderr)
            conn = sqlite3.connect(str(db_path))
            cnt = conn.execute("SELECT COUNT(*) FROM gastos").fetchone()[0]
            conn.close()
            self.assertEqual(cnt, 500)

            # #198: check warns about missing view title & JSON schema field without title
            bad_main = (mod_dir / "main.py").read_text(encoding="utf-8").replace(
                '"title": "Nueva nota"', '"title": ""'
            ).replace('"title": "Título", ', "")
            (mod_dir / "main.py").write_text(bad_main, encoding="utf-8")
            r_chk = subprocess.run(
                [sys.executable, str(cli), "check", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_chk.returncode, 0, r_chk.stderr)
            self.assertIn("title vacío", r_chk.stdout)
            self.assertIn("no tiene 'title'", r_chk.stdout)

            # #200: sdk-docs generates reference from sdk/host.pyi
            sdk_out = Path(tmp) / "SDK.md"
            r_sdk = subprocess.run(
                [sys.executable, str(cli), "sdk-docs", "--out", str(sdk_out)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_sdk.returncode, 0, r_sdk.stderr)
            sdk_md = sdk_out.read_text(encoding="utf-8")
            self.assertIn("preview_xlsx", sdk_md)
            self.assertIn("host.exchange", sdk_md)

    def test_fase5_ast_security_strict_example_manifest_zip_and_error_injection(self):
        import io
        import tomllib
        import zipfile

        # #235 & #250: preview_zip + fault/error injection in host_simulator
        async def run_sim():
            with install_simulator() as sim:
                import host

                buf = io.BytesIO()
                with zipfile.ZipFile(buf, "w") as zf:
                    zf.writestr("datos/a.csv", "x,y\n1,2\n")
                    zf.writestr("readme.txt", "hola")
                sim.register_fake_file("fh_zip", "lote.zip", buf.getvalue())
                prev = await host.files.preview_zip("fh_zip")
                self.assertEqual(prev["entry_count"], 2)
                self.assertEqual(prev["suspicious_paths"], 0)

                sim.inject_error("net", "E_OFFLINE", "Sin señal simulada", once=True)
                with self.assertRaises(host.HostError) as ctx:
                    await host.net.get("https://ejemplo.org/api")
                self.assertEqual(ctx.exception.code, "E_OFFLINE")

                sim.inject_error("sqlite", "E_QUOTA_EXCEEDED", "Cuota llena", once=True)
                with self.assertRaises(host.HostError) as ctx2:
                    await host.sqlite("principal").execute("SELECT 1")
                self.assertEqual(ctx2.exception.code, "E_QUOTA_EXCEEDED")

        asyncio.run(run_sim())

        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"
        with tempfile.TemporaryDirectory() as tmp:
            # #249: example-manifest emits valid TOML with all documented sections
            ex_path = Path(tmp) / "module.example.toml"
            r_ex = subprocess.run(
                [sys.executable, str(cli), "example-manifest", "--out", str(ex_path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_ex.returncode, 0, r_ex.stderr)
            parsed = tomllib.loads(ex_path.read_text(encoding="utf-8"))
            self.assertIn("module", parsed)
            self.assertIn("permissions", parsed)
            self.assertIn("exchange", parsed)

            # #246 & #247: Static AST security warnings + --strict exits non-zero
            mod_dir = Path(tmp) / "app-sec"
            subprocess.run(
                [sys.executable, str(cli), "new", "App Sec", "--dir", str(mod_dir)],
                capture_output=True,
                text=True,
                check=True,
            )
            # Clean scaffold passes --strict
            r_ok = subprocess.run(
                [sys.executable, str(cli), "check", "--strict", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_ok.returncode, 0, r_ok.stdout + r_ok.stderr)

            # Inject unsafe patterns -> warnings trigger and --strict fails
            unsafe_py = (mod_dir / "main.py").read_text(encoding="utf-8") + (
                "\nimport urllib.request\n"
                "async def bad(db, name):\n"
                "    eval('1+1')\n"
                "    await db.query(f'SELECT * FROM t WHERE x = {name}')\n"
            )
            (mod_dir / "main.py").write_text(unsafe_py, encoding="utf-8")
            r_strict = subprocess.run(
                [sys.executable, str(cli), "check", "--strict", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertNotEqual(r_strict.returncode, 0)
            self.assertIn("Seguridad (#246)", r_strict.stdout)
            self.assertIn("eval", r_strict.stdout)
            self.assertIn("urllib", r_strict.stdout)
            self.assertIn("concatena SQL", r_strict.stdout)

    def test_fase6_cli_diff_pack_dev_ci_a11y_batch_and_recorder(self):
        """Fase 6 (#280, #296, #297, #298, #299, #300): batch PDF, diff, pack --dev, new --ci, IPC recorder y a11y."""
        async def run_sim():
            with install_simulator() as sim:
                import host

                sim.start_recording()
                db = host.sqlite("principal")
                await db.execute("CREATE TABLE t (id INT, nombre TEXT)")
                await db.execute("INSERT INTO t VALUES (?1, ?2)", [1, "Palta"])
                q = await db.query("SELECT nombre FROM t")
                self.assertEqual(q["rows"], [["Palta"]])

                # #280: Batch PDF export simulation
                batch_res = await host.reports.export_batch(
                    "@platform/receipt:1.0",
                    [{"title": "Recibo 1"}, {"title": "Recibo 2"}],
                    "lote.pdf",
                )
                self.assertEqual(batch_res["item_count"], 2)
                self.assertEqual(batch_res["page_count"], 2)

                # #299: Stop recording, export Python regression test & replay session
                events = sim.stop_recording()
                self.assertGreaterEqual(len(events), 4)
                test_src = sim.export_recording_test("test_flujo")
                self.assertIn("def test_flujo", test_src)
                self.assertIn("replay_recording", test_src)

            with install_simulator() as sim2:
                replayed = await sim2.replay_recording(events)
                self.assertEqual(len(replayed), len(events))
                self.assertEqual(replayed[2]["rows"], [["Palta"]])

        asyncio.run(run_sim())

        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"
        with tempfile.TemporaryDirectory() as tmp:
            # #298: `paltaforma new --ci` creates GitHub Actions workflow
            mod_dir = Path(tmp) / "app-f6"
            r_new = subprocess.run(
                [sys.executable, str(cli), "new", "App F6", "--ci", "--dir", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_new.returncode, 0, r_new.stderr)
            wf = mod_dir / ".github" / "workflows" / "paltaforma-ci.yml"
            self.assertTrue(wf.is_file())
            self.assertIn("check . --strict", wf.read_text(encoding="utf-8"))

            # #297: `paltaforma pack --dev` validates get_ui_schema() and emits -dev.palta
            pkg_v1 = Path(tmp) / "v1.palta"
            r_dev = subprocess.run(
                [sys.executable, str(cli), "pack", "--dev", str(mod_dir), "--out", str(pkg_v1)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_dev.returncode, 0, r_dev.stdout + r_dev.stderr)
            self.assertIn("Schema verificado en simulador (--dev)", r_dev.stdout)
            self.assertTrue(pkg_v1.is_file())

            # #296: `paltaforma diff v1.palta v2.palta` reports version, permissions and file changes
            toml_path = mod_dir / "module.toml"
            toml_path.write_text(
                toml_path.read_text(encoding="utf-8").replace('version = "0.1.0"', 'version = "0.2.0"')
                + '\n[permissions.net]\nallowed_hosts = ["api.dolarapi.com"]\nallowed_methods = ["GET"]\n',
                encoding="utf-8",
            )
            (mod_dir / "extra.txt").write_text("nuevo archivo\n", encoding="utf-8")
            pkg_v2 = Path(tmp) / "v2.palta"
            subprocess.run(
                [sys.executable, str(cli), "pack", str(mod_dir), "--out", str(pkg_v2)],
                capture_output=True,
                text=True,
                check=True,
            )
            r_diff = subprocess.run(
                [sys.executable, str(cli), "diff", str(pkg_v1), str(pkg_v2)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_diff.returncode, 0, r_diff.stderr)
            self.assertIn("v0.1.0", r_diff.stdout)
            self.assertIn("v0.2.0", r_diff.stdout)
            self.assertIn("api.dolarapi.com", r_diff.stdout)
            self.assertIn("extra.txt", r_diff.stdout)

            # #300: Accessibility check warns on chart view without title
            a11y_dir = Path(tmp) / "app-a11y"
            subprocess.run(
                [sys.executable, str(cli), "new", "App A11y", "--dir", str(a11y_dir)],
                capture_output=True,
                text=True,
                check=True,
            )
            (a11y_dir / "main.py").write_text(
                'async def init(): pass\n'
                'async def get_ui_schema():\n'
                '    return {"views": [{"id": "g", "type": "chart", "title": "", "chart_type": "bar", "data": []}]}\n'
                'async def run_action(a, p): return {}\n',
                encoding="utf-8",
            )
            r_a11y = subprocess.run(
                [sys.executable, str(cli), "check", str(a11y_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertIn("Accesibilidad (#300)", r_a11y.stdout)

    def test_fase7_cli_doctor_migrations_user_guide_multifile_bench(self):
        """Fase 7 (#346-#350): doctor, SQLite migration check, docs --user-guide, --multi-file & bench."""
        import json
        import subprocess
        import tempfile

        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"

        # #346: `paltaforma doctor --json`
        r_doc = subprocess.run(
            [sys.executable, str(cli), "doctor", "--json"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(r_doc.returncode, 0, r_doc.stderr)
        doc_json = json.loads(r_doc.stdout)
        self.assertTrue(doc_json["core_ok"])
        self.assertTrue(any("Python" in c["name"] for c in doc_json["checks"]))

        with tempfile.TemporaryDirectory() as tmp:
            # #349: `paltaforma new --multi-file` creates src/*.py and passes check & pack
            mod_dir = Path(tmp) / "app-multi"
            r_new = subprocess.run(
                [sys.executable, str(cli), "new", "App Multi", "--multi-file", "--dir", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_new.returncode, 0, r_new.stderr)
            self.assertTrue((mod_dir / "src" / "helpers.py").is_file())

            # #347: `paltaforma check` runs in-memory SQLite migration + PRAGMA foreign_key_check
            r_chk = subprocess.run(
                [sys.executable, str(cli), "check", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_chk.returncode, 0, r_chk.stdout + r_chk.stderr)

            # #348: `paltaforma docs --user-guide` generates Rioplatense user guide
            guide_path = Path(tmp) / "GUIA.md"
            r_guide = subprocess.run(
                [sys.executable, str(cli), "docs", str(mod_dir), "--user-guide", "--out", str(guide_path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_guide.returncode, 0, r_guide.stderr)
            guide_txt = guide_path.read_text(encoding="utf-8")
            self.assertIn("# Guía de uso: App Multi", guide_txt)
            self.assertIn(".appbackup", guide_txt)
            self.assertIn("Captura sugerida", guide_txt)

            # #350: `paltaforma bench --iterations 2 --json` measures init/schema/actions
            r_bench = subprocess.run(
                [sys.executable, str(cli), "bench", str(mod_dir), "--iterations", "2", "--json"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_bench.returncode, 0, r_bench.stderr)
            bench_json = json.loads(r_bench.stdout)
            self.assertEqual(bench_json["iterations"], 2)
            self.assertIn("init", bench_json)
            self.assertIn("get_ui_schema", bench_json)
            self.assertIn("listar_notas", bench_json["actions"])

    def test_fase8_cli_i18n_workspace_simulator_linters_and_schema(self):
        """Fase 8 (#396-#400): docs --lang en, IPC 2MB linter, SQL row/timeout linter, init-workspace & JSON Schema."""
        import json

        # #397 & #398: Simulator IPC 2 MB payload linter, SQLite max_rows > 1000 & SQL timeout linter
        async def run_sim():
            with install_simulator() as sim:
                import host

                db = host.sqlite("principal")
                await db.execute("CREATE TABLE big (id INTEGER PRIMARY KEY, txt TEXT)")
                await db.execute("INSERT INTO big (txt) VALUES (?1)", ["ok"])

                # #398: max_rows > 1000 fails in strict_limits mode
                with self.assertRaises(host.HostError) as ctx_rows:
                    await db.query("SELECT * FROM big", max_rows=1500)
                self.assertEqual(ctx_rows.exception.code, "E_INVALID_PARAMS")

                # #397: Payload exceeding 2 MB triggers E_QUOTA_EXCEEDED
                sim.net_handler = lambda _m, _u, _kw: {"blob": "x" * (2 * 1024 * 1024 + 128)}
                with self.assertRaises(host.HostError) as ctx_size:
                    await host.net.get("https://ejemplo.org/giant")
                self.assertEqual(ctx_size.exception.code, "E_QUOTA_EXCEEDED")

                # #398: Tiny SQL timeout triggers E_TIMEOUT on heavy recursive query
                sim.sql_timeout_ms = 1
                with self.assertRaises(host.HostError) as ctx_to:
                    await db.query(
                        "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt WHERE x < 2000000) SELECT SUM(x) FROM cnt"
                    )
                self.assertEqual(ctx_to.exception.code, "E_TIMEOUT")

        asyncio.run(run_sim())

        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"
        with tempfile.TemporaryDirectory() as tmp:
            # #396: `paltaforma docs --lang en` produces English technical sheet
            mod_dir = Path(tmp) / "app-i18n"
            subprocess.run(
                [sys.executable, str(cli), "new", "App I18n", "--dir", str(mod_dir)],
                capture_output=True,
                text=True,
                check=True,
            )
            en_doc = Path(tmp) / "SHEET.md"
            r_en = subprocess.run(
                [sys.executable, str(cli), "docs", str(mod_dir), "--lang", "en", "--out", str(en_doc)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_en.returncode, 0, r_en.stderr)
            en_txt = en_doc.read_text(encoding="utf-8")
            self.assertIn("# Technical Sheet: App I18n", en_txt)
            self.assertIn("## Declared Permissions", en_txt)

            # #399: `paltaforma init-workspace` initializes multi-module repo structure
            ws_dir = Path(tmp) / "mi-workspace"
            r_ws = subprocess.run(
                [sys.executable, str(cli), "init-workspace", str(ws_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_ws.returncode, 0, r_ws.stderr)
            self.assertTrue((ws_dir / "apps").is_dir())
            self.assertTrue((ws_dir / "scripts" / "pack-all.py").is_file())
            self.assertTrue((ws_dir / ".vscode" / "settings.json").is_file())
            self.assertTrue((ws_dir / "sdk" / "module-manifest.schema.json").is_file())

        # #400: Official module-manifest.schema.json is valid JSON Schema Draft-07
        schema_path = REPO_ROOT / "sdk" / "module-manifest.schema.json"
        self.assertTrue(schema_path.is_file())
        schema_obj = json.loads(schema_path.read_text(encoding="utf-8"))
        self.assertEqual(schema_obj["$schema"], "http://json-schema.org/draft-07/schema#")
        self.assertIn("module", schema_obj["properties"])
        self.assertIn("permissions", schema_obj["properties"])
        self.assertIn("@platform/letter-official:1.0", str(schema_obj))

    def test_fase9_cli_logs_min_host_pytest_tsv_and_fuzzer(self):
        """Fase 9 (#434, #435, #446, #448, #449, #450): TSV/max_rows preview, logs, fuzzer, pytest pyproject & min_host_version."""
        import json

        from host_simulator import fuzz_run_action

        # #434, #435, #448: Configurable preview_csv rows, .tsv auto-delimiter & run_action fuzzer
        async def run_sim():
            with install_simulator() as sim:
                import host

                tsv_lines = ["Item\tMonto"] + [f"Fila{i}\t{i * 100}" for i in range(1, 25)]
                sim.register_fake_file("fh_tsv", "datos.tsv", "\n".join(tsv_lines))
                prev12 = await host.files.preview_csv("fh_tsv", max_rows=12)
                self.assertEqual(prev12["delimiter"], "\t")
                self.assertEqual(len(prev12["rows"]), 12)

                async def safe_action(action: str, payload: dict):
                    _ = str(payload.get("titulo") or "")
                    return {"type": "notification", "level": "info", "message": action}

                rep_ok = await fuzz_run_action(safe_action, ["guardar", "buscar"])
                self.assertTrue(rep_ok["ok"])
                self.assertGreaterEqual(rep_ok["cases_run"], 14)

                async def buggy_action(_action: str, payload: dict):
                    return {"len": len(payload["titulo"])}  # crashes on None / missing

                rep_bad = await fuzz_run_action(buggy_action, ["guardar"])
                self.assertFalse(rep_bad["ok"])
                self.assertGreater(len(rep_bad["crashes"]), 0)

        asyncio.run(run_sim())

        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"
        with tempfile.TemporaryDirectory() as tmp:
            # #449: `paltaforma new` generates pyproject.toml with pytest-asyncio & coverage config
            mod_dir = Path(tmp) / "app-f9"
            subprocess.run(
                [sys.executable, str(cli), "new", "App F9", "--dir", str(mod_dir)],
                capture_output=True,
                text=True,
                check=True,
            )
            pyproj = mod_dir / "pyproject.toml"
            self.assertTrue(pyproj.is_file())
            self.assertIn("asyncio_mode", pyproj.read_text(encoding="utf-8"))

            # #450: `paltaforma check` warns when min_host_version is too old for Phase 3/Exchange APIs
            toml_path = mod_dir / "module.toml"
            toml_txt = toml_path.read_text(encoding="utf-8").replace(
                'min_host_version = "0.3.0"', 'min_host_version = "0.1.0"'
            ) + '\n[permissions.exchange]\nconsumes = ["palta.contact/v1"]\n'
            toml_path.write_text(toml_txt, encoding="utf-8")
            r_chk = subprocess.run(
                [sys.executable, str(cli), "check", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_chk.returncode, 0, r_chk.stderr)
            self.assertIn("Compatibilidad (#450)", r_chk.stdout)

            # #446: `paltaforma logs` reads JSONL host.log cleanly
            fake_log = Path(tmp) / "host.log"
            fake_log.write_text(
                json.dumps({"timestamp": "2026-12-24T10:00:00Z", "level": "info", "component": "host", "message": "Arranque OK"}) + "\n"
                + json.dumps({"timestamp": "2026-12-24T10:01:00Z", "level": "error", "component": "net", "message": "Timeout simulado"}) + "\n",
                encoding="utf-8",
            )
            r_logs = subprocess.run(
                [sys.executable, str(cli), "logs", "--path", str(fake_log), "--lines", "10", "--no-color"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_logs.returncode, 0, r_logs.stderr)
            self.assertIn("Arranque OK", r_logs.stdout)
            self.assertIn("Timeout simulado", r_logs.stdout)

    def test_fase10_cli_vscode_sign_bundle_audit_and_cookbook(self):
        """Fase 10 (#496, #497, #498, #499, #500): --vscode, sign, cookbook, bundle-offline y audit-module."""
        import json

        import cookbook

        # #498: Cookbook executable recipes (FTS5, Windows-1252 CSV, Typst from SQLite, Sidecar RPC)
        cb = asyncio.run(cookbook.run_all_cookbook_recipes())
        self.assertEqual(cb["fts5_count"], 1)
        self.assertEqual(cb["csv_rows"][0]["concepto"], "Facturación Técnica")
        self.assertAlmostEqual(cb["csv_rows"][0]["importe"], 12345.67, places=2)
        self.assertEqual(cb["typst_template"], "@platform/report:1.0")
        self.assertTrue(cb["sidecar_ok"])

        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"
        with tempfile.TemporaryDirectory() as tmp:
            # #496: `paltaforma new --vscode` creates .vscode/tasks.json & settings.json
            mod_dir = Path(tmp) / "app-f10"
            r_new = subprocess.run(
                [sys.executable, str(cli), "new", "App F10", "--vscode", "--dir", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_new.returncode, 0, r_new.stderr)
            self.assertTrue((mod_dir / ".vscode" / "tasks.json").is_file())
            self.assertTrue((mod_dir / ".vscode" / "settings.json").is_file())
            tasks_cfg = json.loads((mod_dir / ".vscode" / "tasks.json").read_text(encoding="utf-8"))
            self.assertGreaterEqual(len(tasks_cfg["tasks"]), 4)

            # Pack module to test sign --dry-run (#497) and bundle-offline (#499)
            pkg = Path(tmp) / "app-f10.palta"
            r_pack = subprocess.run(
                [sys.executable, str(cli), "pack", str(mod_dir), "--out", str(pkg)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_pack.returncode, 0, r_pack.stdout + r_pack.stderr)

            # #497: `paltaforma sign --dry-run`
            r_sign = subprocess.run(
                [sys.executable, str(cli), "sign", str(pkg), "--dry-run"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_sign.returncode, 0, r_sign.stderr)
            self.assertIn("minisign -S", r_sign.stdout)
            self.assertIn("SHA-256=", r_sign.stdout)

            # #499: `paltaforma bundle-offline`
            kit_dir = Path(tmp) / "kit-offline"
            r_kit = subprocess.run(
                [sys.executable, str(cli), "bundle-offline", "--out", str(kit_dir), str(pkg)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_kit.returncode, 0, r_kit.stderr)
            self.assertTrue((kit_dir / "manifest-kit.json").is_file())
            self.assertTrue((kit_dir / "LEEME-OFFLINE.md").is_file())
            kit_manifest = json.loads((kit_dir / "manifest-kit.json").read_text(encoding="utf-8"))
            self.assertGreaterEqual(kit_manifest["file_count"], 2)

            # #500: `paltaforma audit-module --json`
            r_aud = subprocess.run(
                [sys.executable, str(cli), "audit-module", str(mod_dir), "--json"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_aud.returncode, 0, r_aud.stdout + r_aud.stderr)
            aud = json.loads(r_aud.stdout)
            self.assertGreaterEqual(aud["total_score"], 90)
            self.assertEqual(aud["grade"], "A")
            self.assertIn("seguridad_ast", aud["categories"])

    def test_host_pyi_and_simulator_full_method_parity(self):
        """Garantiza paridad 100% de métodos públicos entre sdk/host.pyi y sdk/host_simulator.py."""
        import ast

        def class_methods(path: Path, cls_name: str) -> set[str]:
            tree = ast.parse(path.read_text(encoding="utf-8"))
            for node in tree.body:
                if isinstance(node, ast.ClassDef) and node.name == cls_name:
                    return {
                        m.name
                        for m in node.body
                        if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)) and not m.name.startswith("_")
                    }
            return set()

        pyi_path = REPO_ROOT / "sdk" / "host.pyi"
        sim_path = REPO_ROOT / "sdk" / "host_simulator.py"
        pairs = [
            ("_SqliteAlias", "SimulatedSqliteAlias"),
            ("_Reports", "_SimReports"),
            ("_Net", "_SimNet"),
            ("_Files", "_SimFiles"),
            ("_Sidecar", "_SimSidecar"),
            ("_Exchange", "_SimExchange"),
            ("_Ui", "_SimUi"),
            ("_App", "_SimApp"),
        ]
        for pyi_cls, sim_cls in pairs:
            missing = sorted(class_methods(pyi_path, pyi_cls) - class_methods(sim_path, sim_cls))
            self.assertEqual(missing, [], f"Métodos faltantes en {sim_cls}: {missing}")

        async def exercise_new_files_methods():
            with install_simulator() as sim:
                sim.register_fake_file("fh_1", "logo.png", b"\x89PNG\r\n\x1a\n")
                opened = await sim.files.pick_open(extensions=["png"])
                self.assertFalse(opened["cancelled"])
                self.assertEqual(opened["file_handle"], "fh_1")

                asset = await sim.files.copy_to_profile_asset("fh_1", "logo")
                self.assertTrue(asset["stored"])

                saved = await sim.files.pick_save("salida.txt", max_bytes=64)
                wh = saved["write_handle"]
                await sim.files.write_text(wh, "hola ")
                await sim.files.write_bytes(wh, b"paltaforma")
                committed = await sim.files.commit_save(wh)
                self.assertTrue(committed["committed"])
                self.assertEqual(committed["size_bytes"], 15)

                fld = await sim.files.pick_folder("Facturas", read_only=False)
                granted = await sim.files.folder_list_granted()
                self.assertEqual(granted["folders"][0]["folder_id"], fld["folder_id"])

        asyncio.run(exercise_new_files_methods())

    def test_sdk_docs_md_in_sync_with_host_pyi(self):
        """Garantiza que docs/SDK.md esté 100% sincronizado con sdk/host.pyi."""
        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"
        sdk_md = (REPO_ROOT / "docs" / "SDK.md").read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / "SDK.md"
            r = subprocess.run(
                [sys.executable, str(cli), "sdk-docs", "--out", str(out_path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            generated = out_path.read_text(encoding="utf-8")
        self.assertEqual(
            sdk_md,
            generated,
            "docs/SDK.md está desactualizado respecto de sdk/host.pyi; regeneralo con `python3 scripts/paltaforma-cli.py sdk-docs`.",
        )

    def test_fase11_ux_cli_lint_preview_and_audit(self):
        """Fase 11 #546–#550: Linting heurístico UI/UX, preview-schema --ux-audit, plantillas new y puntaje usabilidad_ux."""
        import json

        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"
        self.assertTrue((REPO_ROOT / "docs" / "UI-UX-GUIDELINES.md").is_file())

        with tempfile.TemporaryDirectory() as tmp:
            mod_dir = Path(tmp) / "app-ux"
            # #549: `paltaforma new` generates starter with x-format-hint, undo_action and actionable empty_message
            r_new = subprocess.run(
                [sys.executable, str(cli), "new", "Notas UX", "--dir", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_new.returncode, 0, r_new.stderr)
            main_src = (mod_dir / "main.py").read_text(encoding="utf-8")
            self.assertIn("x-format-hint", main_src)
            self.assertIn("undo_action", main_src)
            self.assertIn("empty_message", main_src)

            # #548: `paltaforma preview-schema --ux-audit` outputs hierarchy & estimated completion time
            out_html = Path(tmp) / "preview.html"
            r_prev = subprocess.run(
                [
                    sys.executable,
                    str(cli),
                    "preview-schema",
                    "--ux-audit",
                    "--out",
                    str(out_html),
                    str(mod_dir),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_prev.returncode, 0, r_prev.stderr)
            self.assertIn("Mapa UX del esquema declarativo", r_prev.stdout)
            self.assertIn("tiempo est. completado", r_prev.stdout)
            self.assertIn("Auditoría UX del esquema (#548)", out_html.read_text(encoding="utf-8"))

            # #550: `paltaforma audit-module --json` includes `usabilidad_ux` with full score
            r_aud = subprocess.run(
                [sys.executable, str(cli), "audit-module", str(mod_dir), "--json"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_aud.returncode, 0, r_aud.stdout + r_aud.stderr)
            aud = json.loads(r_aud.stdout)
            self.assertIn("usabilidad_ux", aud["categories"])
            self.assertEqual(aud["categories"]["usabilidad_ux"]["score"], 10)
            self.assertEqual(aud["max_score"], 100)

            # #546: `paltaforma check --strict` flags ungrouped >10-field forms and unhinted `pattern` fields
            overloaded_fields = ",\n".join(
                f'"c{i}": {{"type": "string", "title": "Campo {i}"}}' for i in range(12)
            )
            (mod_dir / "main.py").write_text(
                "async def init():\n    return None\n\n"
                "async def get_ui_schema():\n"
                "    return {'views': [{'id': 'f', 'title': 'Carga densa', 'type': 'form', 'action': 'ok', "
                "'input_schema': {'type': 'object', 'properties': {"
                + overloaded_fields
                + ", 'codigo': {'type': 'string', 'title': 'Código', 'pattern': '^[A-Z]{3}$'}}}}]}\n\n"
                "async def run_action(action, payload):\n    return {'type': 'notification', 'message': 'ok'}\n",
                encoding="utf-8",
            )
            r_strict = subprocess.run(
                [sys.executable, str(cli), "check", "--strict", str(mod_dir)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertNotEqual(r_strict.returncode, 0)
            combined_out = r_strict.stdout + r_strict.stderr
            self.assertIn("Usabilidad UX (#546)", combined_out)
            self.assertIn("sin agrupar", combined_out)
            self.assertIn("pattern", combined_out)

    def test_fase12_contrast_cookbook_and_ux_release_checklist(self):
        """Fase 12 #596–#600: Kitchen Sink patrones UX, doctor WCAG AA, cookbook helpers y UX Release Checklist."""
        import json

        cli = REPO_ROOT / "scripts" / "paltaforma-cli.py"

        # #596: Kitchen Sink includes interactive `ux_patrones` view and passes `--strict`
        r_ks = subprocess.run(
            [sys.executable, str(cli), "check", "--strict", str(REPO_ROOT / "examples" / "kitchen-sink")],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(r_ks.returncode, 0, r_ks.stdout + r_ks.stderr)
        ks_src = (REPO_ROOT / "examples" / "kitchen-sink" / "main.py").read_text(encoding="utf-8")
        self.assertIn('"id": "ux_patrones"', ks_src)
        self.assertIn("x-autofill-from", ks_src)

        # #598: `paltaforma doctor --json` validates WCAG AA contrast on built-in CSS themes
        r_doc = subprocess.run(
            [sys.executable, str(cli), "doctor", "--json"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(r_doc.returncode, 0, r_doc.stdout + r_doc.stderr)
        doc_rep = json.loads(r_doc.stdout)
        contrast_chk = next(
            (c for c in doc_rep["checks"] if "Contraste WCAG" in c["name"]), None
        )
        self.assertIsNotNone(contrast_chk)
        self.assertTrue(contrast_chk["ok"], contrast_chk)

        # #599: Typed cookbook helpers for `undo_action` & 3-part actionable errors
        sys.path.insert(0, str(REPO_ROOT / "sdk"))
        import cookbook  # type: ignore[import-not-found]

        undo_resp = cookbook.notify_with_undo(
            "Registro borrado.", "restaurar", {"id": 7}, refresh_views=["tabla"]
        )
        self.assertEqual(undo_resp["undo_action"], "restaurar")
        self.assertEqual(undo_resp["undo_payload"], {"id": 7})
        err_resp = cookbook.actionable_error(
            "No se pudo importar", "el CSV está vacío", "elegí un archivo con al menos 1 fila"
        )
        self.assertIn("Causa:", err_resp["message"])
        self.assertIn("Acción sugerida:", err_resp["message"])

        # #600: `paltaforma docs` includes UX Release Checklist
        with tempfile.TemporaryDirectory() as tmp:
            out_md = Path(tmp) / "FICHA.md"
            r_docs = subprocess.run(
                [sys.executable, str(cli), "docs", str(REPO_ROOT / "examples" / "kitchen-sink"), "--out", str(out_md)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_docs.returncode, 0, r_docs.stderr)
            self.assertIn("Lista de verificación UX pre-publicación", out_md.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
