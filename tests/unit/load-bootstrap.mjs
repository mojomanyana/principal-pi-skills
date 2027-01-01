import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "../..");

/** The bootstrap extension as a module. The file is plain JavaScript with the ending .ts, which Node 20 (our CI) cannot import. */
export async function loadBootstrap() {
  const dir = mkdtempSync(join(tmpdir(), "principal-boot-"));
  const mjs = join(dir, "bootstrap.mjs");
  const src = readFileSync(resolve(root, "extensions/bootstrap.ts"), "utf8").replace(
    'resolve(dirname(fileURLToPath(import.meta.url)), "..")',
    JSON.stringify(root),
  );
  writeFileSync(mjs, src);
  const mod = await import(pathToFileURL(mjs).href);
  return { fn: mod.default, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
