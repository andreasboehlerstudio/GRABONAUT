// Built-in modules only. Run through third-party.mjs --windows-notices PATH.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const read = (file) => readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trimEnd();
const revisionNotices = JSON.parse(read(new URL("./upstream-notices.json", import.meta.url)));

export function windowsCrates(root) {
  const tree = execFileSync("cargo", [
    "tree", "--locked", "--offline", "--target", "x86_64-pc-windows-msvc",
    "-p", "prism-app", "-p", "prism-native-host", "--features", "tauri/custom-protocol",
    "--edges", "normal", "--prefix", "none", "--format", "{p}|{l}|{r}",
  ], { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const registry = join(process.env.CARGO_HOME || join(homedir(), ".cargo"), "registry", "src");
  const caches = readdirSync(registry).map((folder) => join(registry, folder));
  const packages = new Map();
  for (const raw of tree.trim().split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const line = raw.replace(/ \(\*\)$/, "");
    if (/^prism-[\w-]+ v\S+ \(.+\)\|/.test(line)) continue;
    const match = /^(\S+) v([^ |]+)(?: \(proc-macro\))?\|([^|]*)\|(.*)$/.exec(line);
    if (!match) throw new Error("Unexpected cargo tree entry: " + line);
    const [, name, version, license, repo] = match;
    const key = name + "-" + version;
    if (packages.has(key)) continue;
    const dir = caches.map((base) => join(base, key)).find(existsSync);
    if (!dir) throw new Error("Missing crate source: " + key);
    packages.set(key, { name, version, license, dir, source: repo || "https://crates.io/crates/" + name });
  }
  return [...packages.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function licenseFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((file) => {
    if (!/^(?:licen[cs]e|copying|copyright|notice|unlicense|ofl|third[-_]party[-_]notices)/i.test(file.name)) return [];
    if (file.isDirectory()) return readdirSync(join(dir, file.name), { withFileTypes: true })
      .filter((f) => f.isFile()).map((f) => join(file.name, f.name));
    return file.isFile() ? [file.name] : [];
  }).sort().map((name) => ({ name, text: read(join(dir, name)) }));
}

export function writeNotices(root, crates, ui, ext, output) {
  if (!output || !ui.length || !crates.length) throw new Error("Output path, installed npm packages and Rust sources required");
  const texts = new Map();
  const index = [];
  const missing = [];
  const add = (name, license, source, files) => {
    const refs = [];
    for (const f of files) {
      if (!f.text || f.text.includes("\0")) throw new Error("Invalid notice: " + name + " " + f.name);
      if (!texts.has(f.text)) texts.set(f.text, "L" + String(texts.size + 1).padStart(3, "0"));
      refs.push("[" + texts.get(f.text) + "] " + f.name);
    }
    if (!refs.length) missing.push(name);
    index.push([name + "  |  " + license, source, ...refs].join("\n"));
  };
  const fonts = join(root, "app", "src", "design", "fonts");
  add("Prism", "MIT", "https://github.com/FortoGraphy/prism-download-manager", [{ name: "LICENSE", text: read(join(root, "LICENSE")) }]);
  for (const [name, file, site] of [["Inter", "OFL-Inter.txt", "https://rsms.me/inter/"], ["JetBrains Mono", "OFL-JetBrainsMono.txt", "https://www.jetbrains.com/lp/mono/"]]) {
    add(name, "OFL-1.1", site, [{ name: file, text: read(join(fonts, file)) }]);
  }
  for (const packages of [ui, ext]) {
    for (const p of packages) {
      const files = licenseFiles(p.dir);
      // Several Tauri JS packages contain an SPDX declaration only.
      if (p.name.startsWith("@tauri-apps/") && files.every((f) => f.name.endsWith(".spdx"))) {
        files.push(...licenseFiles(join(root, "app", "node_modules", "@tauri-apps", "api")).filter((f) => !f.name.endsWith(".spdx")));
      }
      add("npm / " + p.name + " " + p.version, p.name === "lucide-react" ? "ISC and MIT (Feather-derived icons)" : p.license, p.source, files);
    }
  }
  const mpl = crates.find((p) => p.name === "cssparser" && p.license === "MPL-2.0");
  const apache = crates.find((p) => p.name === "anyhow" && p.license.includes("Apache-2.0"));
  for (const p of crates) {
    const files = licenseFiles(p.dir);
    // Some published archives omit their repository's root license file.
    // Match the exact source revision recorded by cargo package.
    if (!files.length && existsSync(join(p.dir, ".cargo_vcs_info.json"))) {
      const notice = revisionNotices[JSON.parse(read(join(p.dir, ".cargo_vcs_info.json"))).git.sha1];
      if (notice) files.push({ name: notice.source, text: notice.text });
    }
    if (p.name === "selectors" && p.license === "MPL-2.0" && !files.length && mpl) {
      const header = read(join(p.dir, "lib.rs")).match(/^\/\*[^]*?\*\//)?.[0];
      if (header) files.push({ name: "lib.rs", text: header });
      files.push({ name: "Mozilla Public License 2.0", text: read(join(mpl.dir, "LICENSE")) });
    }
    if (p.license === "Apache-2.0" && apache && !files.some((f) => f.text.includes("END OF TERMS AND CONDITIONS"))) {
      files.push({ name: "Apache License 2.0", text: read(join(apache.dir, "LICENSE-APACHE")) });
    }
    add("Rust / " + p.name + " " + p.version, p.license, "https://crates.io/crates/" + p.name + "/" + p.version, files);
  }
  if (missing.length) throw new Error("Missing notices: " + missing.join(", "));
  const intro = [
    "GRABONAUT  /  Third-party notices for Windows x64",
    "================================================",
    "This package includes software from Prism and the projects listed below.",
    "The index maps each component to its notices. Identical texts appear once.",
    "Exact Rust crate sources are available at the versioned links in the index.",
    "Separately installed tools and system components are listed in THIRD_PARTY.md.",
    "", "COMPONENT INDEX", "",
  ].join("\n");
  const body = [...texts].map(([text, ref]) => "[" + ref + "]\n" + "-".repeat(72) + "\n" + text);
  writeFileSync(output, [intro, ...index, "LICENSES AND NOTICES", ...body].join("\n\n") + "\n");
  console.log(output + ": " + crates.length + " crates, " + (ui.length + ext.length) + " npm packages, " + texts.size + " distinct texts");
}
