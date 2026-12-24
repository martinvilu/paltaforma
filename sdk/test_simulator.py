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


if __name__ == "__main__":
    unittest.main()
