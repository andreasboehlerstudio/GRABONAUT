// Generates THIRD_PARTY.md: every Rust crate and production npm package shipped with
// GRABONAUT, with version, license and source. Run from the repo root:
//   node scripts/third-party.mjs
// Windows release, without fetching other platforms' crates:
//   node scripts/third-party.mjs --windows-notices PATH
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { windowsCrates, writeNotices } from "./windows-notices.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function rustCrates() {
  const meta = JSON.parse(
    execFileSync("cargo", ["metadata", "--format-version", "1", "--locked"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    }),
  );
  const members = new Set(meta.workspace_members);
  // Only packages reachable through normal (non-dev, non-build) edges from the members.
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const keep = new Set();
  const stack = [...members];
  while (stack.length) {
    const id = stack.pop();
    if (keep.has(id)) continue;
    keep.add(id);
    for (const dep of nodes.get(id)?.deps ?? []) {
      if (dep.dep_kinds.some((k) => k.kind === null)) stack.push(dep.pkg);
    }
  }
  return meta.packages
    .filter((p) => keep.has(p.id) && !members.has(p.id))
    .map((p) => ({ name: p.name, version: p.version, license: p.license ?? p.license_file ?? "see source", source: p.repository ?? `https://crates.io/crates/${p.name}` }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function npmPackages(dir) {
  // A peer dependency may appear in npm ls before its full dependency subtree.
  // Use the lockfile's installed paths so transitive packages aren't lost.
  const lock = JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"));
  const out = new Map();
  for (const [path, info] of Object.entries(lock.packages)) {
    if (!path || info.dev) continue;
    const installed = join(dir, path);
    if (info.optional && !existsSync(installed)) continue;
    const pkg = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
    const { name, version } = pkg;
    if (version !== info.version) throw new Error("Mismatched package: " + name);
    const license = typeof pkg.license === "string" ? pkg.license : pkg.license?.type ?? "unknown";
    const repo = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
    const source = repo?.replace(/^git\+/, "").replace(/\.git$/, "") ?? "https://www.npmjs.com/package/" + name;
    out.set(name + "@" + version, { name, version, license, source, dir: installed });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const table = (rows) =>
  ["| Package | Version | License | Source |", "|---|---|---|---|", ...rows.map((r) => `| ${r.name} | ${r.version} | ${r.license} | ${r.source} |`)].join("\n");

const portable = process.argv.indexOf("--windows-notices");
const windows = portable < 0 ? [] : windowsCrates(root);
// Retain the inventory for other targets when only Windows sources are cached.
// Prune crates removed from the lockfile and merge all current Windows entries.
function refreshWindows() {
  const lock = readFileSync(join(root, "Cargo.lock"), "utf8");
  const locked = new Set([...lock.matchAll(/\[\[package\]\]\s+name = "([^"]+)"\s+version = "([^"]+)"/g)].map(m => m[1] + "@" + m[2]));
  const table = readFileSync(join(root, "THIRD_PARTY.md"), "utf8").split("## Rust crates")[1].split("## UI npm")[0];
  const rows = new Map();
  for (const line of table.split(/\r?\n/)) {
    const [, name, version, license, source] = line.split("|").map(s => s.trim());
    if (locked.has(name + "@" + version)) rows.set(name + "@" + version, { name, version, license, source });
  }
  for (const p of windows) if (!rows.has(p.name + "@" + p.version)) rows.set(p.name + "@" + p.version, p);
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}
const rust = portable < 0 ? rustCrates() : refreshWindows();
const ui = npmPackages(join(root, "app"));
const ext = npmPackages(join(root, "extension"));
if (portable >= 0) writeNotices(root, windows, ui, ext, process.argv[portable + 1]);
const licenses = new Map();
for (const r of [...rust, ...ui, ...ext]) licenses.set(r.license, (licenses.get(r.license) ?? 0) + 1);

const md = `# Third-party components

GRABONAUT is an MIT-licensed fork of [Prism](https://github.com/FortoGraphy/prism-download-manager).
The original copyright notice is in LICENSE. The tables below cover multiple platforms.
Run \`node scripts/third-party.mjs\` to refresh the inventory or
\`node scripts/third-party.mjs --windows-notices THIRD-PARTY-NOTICES.txt\` for the Windows release.

## Bundled or downloaded at runtime (not linked)

| Component | License | How it is used |
|---|---|---|
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Unlicense | Downloaded on first use from the official GitHub release, SHA-256 verified, run as a separate process. |
| [FFmpeg](https://ffmpeg.org) (BtbN builds) | GPL-3.0 (gpl build) / LGPL-2.1 | System copy preferred; otherwise downloaded on demand and checksum-verified; run as a separate process, never linked. |
| [Deno](https://deno.com) | MIT | Downloaded on demand as the JavaScript runtime yt-dlp needs for YouTube; separate process. |
| [Manrope](https://github.com/sharanda/manrope) | SIL OFL 1.1 | Bundled via @fontsource-variable/manrope. |
| [Lucide](https://lucide.dev/) | ISC and MIT | UI icons, including derivatives of Feather icons under MIT. |
| [fflate](https://github.com/101arrowz/fflate) | MIT | Reads ZIP archives containing JDownloader link lists. |
| [Inter](https://rsms.me/inter/) | SIL OFL 1.1 | UI font, bundled (see app/src/design/fonts/OFL-Inter.txt). |
| [JetBrains Mono](https://www.jetbrains.com/lp/mono/) | SIL OFL 1.1 | Monospaced numerals font, bundled. |
| Microsoft Edge WebView2 / WebKitGTK / WKWebView | Platform components | System web view used by Tauri. |

## License summary

${[...licenses.entries()].sort((a, b) => b[1] - a[1]).map(([l, n]) => `- ${l}: ${n}`).join("\n")}

## Rust crates (${rust.length})

${table(rust)}

## UI npm packages (${ui.length})

${table(ui)}

## Extension npm packages (${ext.length})

${ext.length ? table(ext) : "_None at runtime — the extension bundle has no third-party runtime code._"}
`;

writeFileSync(join(root, "THIRD_PARTY.md"), md);
console.log(`THIRD_PARTY.md: ${rust.length} crates, ${ui.length + ext.length} npm packages`);
