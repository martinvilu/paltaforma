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


if __name__ == "__main__":
    unittest.main()
