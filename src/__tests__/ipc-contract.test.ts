import { describe, expect, it } from "vitest";

interface FsLike {
  readFileSync: (path: string, encoding: string) => string;
  readdirSync: (
    path: string,
    opts: { withFileTypes: true }
  ) => Array<{ name: string; isDirectory: () => boolean }>;
}

async function loadFs(): Promise<FsLike> {
  return (await import(/* @vite-ignore */ String("node:fs"))) as FsLike;
}

function collectFiles(fs: FsLike, dir: string, ext: string, skipDir?: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (skipDir && entry.name === skipDir) continue;
      out.push(...collectFiles(fs, full, ext, skipDir));
    } else if (entry.name.endsWith(ext)) {
      out.push(full);
    }
  }
  return out;
}

describe("Contrato estático Rust ↔ TypeScript ↔ Templates", () => {
  it("garantiza que todo invoke() de TypeScript esté registrado en generate_handler! de Rust", async () => {
    const fs = await loadFs();
    const libRs = fs.readFileSync("src-tauri/src/lib.rs", "utf-8");
    const handlerMatch = /tauri::generate_handler!\[([\s\S]*?)\]/.exec(libRs);
    expect(handlerMatch, "No se encontró tauri::generate_handler! en lib.rs").toBeTruthy();

    const rustCommands = new Set(
      (handlerMatch?.[1] ?? "").match(/\b[a-z_][a-z0-9_]*\b/g) ?? []
    );

    const missing: Array<{ file: string; cmd: string }> = [];
    for (const file of collectFiles(fs, "src", ".ts", "__tests__")) {
      const content = fs.readFileSync(file, "utf-8");
      const re = /\binvoke(?:<[^>]*>)?\(\s*["']([a-z0-9_]+)["']/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(content)) !== null) {
        if (!rustCommands.has(m[1])) {
          missing.push({ file, cmd: m[1] });
        }
      }
    }

    expect(
      missing,
      `Comandos invocados en TS sin handler en Rust: ${JSON.stringify(missing)}`
    ).toEqual([]);
  });

  it("garantiza que todo emit('paltaforma://...') en Rust tenga listener en TypeScript", async () => {
    const fs = await loadFs();
    const rustEmits = new Set<string>();
    for (const file of collectFiles(fs, "src-tauri/src", ".rs")) {
      const code = fs.readFileSync(file, "utf-8").split("#[cfg(test)]")[0];
      const re = /\.emit\(\s*["'](paltaforma:\/\/[^"']+)["']/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(code)) !== null) rustEmits.add(m[1]);
    }

    const tsListens = new Set<string>();
    for (const file of collectFiles(fs, "src", ".ts", "__tests__")) {
      const content = fs.readFileSync(file, "utf-8");
      const re = /\blisten(?:<[^>]*>)?\(\s*["'](paltaforma:\/\/[^"']+)["']/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(content)) !== null) tsListens.add(m[1]);
    }

    const unhandled = [...rustEmits].filter((ev) => !tsListens.has(ev)).sort();
    expect(
      unhandled,
      `Eventos emitidos por Rust sin listener en TS: ${unhandled.join(", ")}`
    ).toEqual([]);
  });

  it("mantiene alineados los campos de GlobalSettings, PrintProfile e InstallInspection", async () => {
    const fs = await loadFs();
    const configRs = fs.readFileSync("src-tauri/src/config.rs", "utf-8");
    const installerRs = fs.readFileSync("src-tauri/src/installer.rs", "utf-8");
    const ipcTypesTs = fs.readFileSync("src/ipc-types.ts", "utf-8");

    const extractRustFields = (src: string, structName: string): Set<string> => {
      const m = new RegExp(`pub struct ${structName}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(src);
      expect(m, `Struct ${structName} no encontrado`).toBeTruthy();
      return new Set(
        [...(m?.[1] ?? "").matchAll(/^\s*pub\s+([a-z_0-9]+)\s*:/gm)].map((x) => x[1])
      );
    };
    const extractTsFields = (src: string, ifaceName: string): Set<string> => {
      const m = new RegExp(`export interface ${ifaceName}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(src);
      expect(m, `Interface ${ifaceName} no encontrada`).toBeTruthy();
      return new Set(
        [...(m?.[1] ?? "").matchAll(/^\s*([a-z_0-9]+)\??\s*:/gm)].map((x) => x[1])
      );
    };

    const gsRust = extractRustFields(configRs, "GlobalSettings");
    const gsTs = extractTsFields(ipcTypesTs, "GlobalSettings");
    expect([...gsTs].filter((f) => !gsRust.has(f))).toEqual([]);

    const ppRust = extractRustFields(configRs, "PrintProfile");
    const ppTs = extractTsFields(ipcTypesTs, "PrintProfile");
    expect([...ppTs].filter((f) => !ppRust.has(f))).toEqual([]);
    expect([...ppRust].filter((f) => !ppTs.has(f))).toEqual([]);

    const iiRust = extractRustFields(installerRs, "InstallInspection");
    const iiTs = extractTsFields(ipcTypesTs, "InstallInspection");
    expect([...iiTs].filter((f) => !iiRust.has(f))).toEqual([]);
    expect([...iiRust].filter((f) => !iiTs.has(f))).toEqual([]);
  });

  it("garantiza que los IDs @platform/* del catálogo en index.html existan en typst_pdf.rs", async () => {
    const fs = await loadFs();
    const html = fs.readFileSync("index.html", "utf-8");
    const typstRs = fs.readFileSync("src-tauri/src/plugins/typst_pdf.rs", "utf-8");

    const selMatch = /<select id="tpl-catalog-select"[\s\S]*?<\/select>/.exec(html);
    expect(selMatch).toBeTruthy();
    const htmlIds = [...(selMatch?.[0] ?? "").matchAll(/value="(@platform\/[^"]+)"/g)].map(
      (m) => m[1]
    );
    expect(htmlIds.length).toBeGreaterThan(0);

    const missing = htmlIds.filter((id) => !typstRs.includes(`"${id}"`));
    expect(
      missing,
      `Plantillas en index.html inexistentes en typst_pdf.rs: ${missing.join(", ")}`
    ).toEqual([]);
  });

  it("verifica que main.ts no lea claves obsoletas en DTOs de red, caché, archivos ni sweeps SQLite", async () => {
    const fs = await loadFs();
    const mainTs = fs.readFileSync("src/main.ts", "utf-8");
    expect(mainTs).not.toMatch(/\bdiag\.https_proxy_error\b/);
    expect(mainTs).not.toMatch(/\bci\.file_count\b/);
    expect(mainTs).not.toMatch(/\brep\.checked_count\b/);
    expect(mainTs).not.toMatch(/\brep\.corrupt_count\b/);
    expect(mainTs).not.toMatch(/\bs\.file_count\b/);
  });

  it("verifica que no queden IDs DOM corruptos con prefijo 'ctx.' en módulos extraídos", async () => {
    const fs = await loadFs();
    const badIds: Array<{ file: string; id: string }> = [];
    for (const file of collectFiles(fs, "src", ".ts", "__tests__")) {
      const content = fs.readFileSync(file, "utf-8");
      const re = /getElementById\(\s*["']([^"']*ctx\.[^"']*)["']\s*\)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(content)) !== null) {
        badIds.push({ file, id: m[1] });
      }
    }
    expect(badIds).toEqual([]);
  });

  it("prohíbe escapes de tipado 'any' y 'as any' en todo el código TypeScript de producción", async () => {
    const fs = await loadFs();
    const offenders: Array<{ file: string; line: number; snippet: string }> = [];
    for (const file of collectFiles(fs, "src", ".ts", "__tests__")) {
      const lines = fs.readFileSync(file, "utf-8").split("\n");
      lines.forEach((line, idx) => {
        if (/(?::\s*any\b|<any>|any\[\]|Record<[^,>]+,\s*any>|\bas\s+any\b)/.test(line)) {
          offenders.push({ file, line: idx + 1, snippet: line.trim() });
        }
      });
    }
    expect(
      offenders,
      `Escapes 'any' detectados en TS de producción: ${JSON.stringify(offenders)}`
    ).toEqual([]);
  });
});
