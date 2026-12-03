// Local link import. Only URL fields are read; passwords, paths, auto-start options,
// comments and other settings in third-party containers have no effect here.
import { unzipSync } from "fflate";

const MiB = 1024 * 1024;
const maxFile = 32 * MiB;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const link = /\b(?:(?:https?|ftps?|jdlist|jd):\/\/|magnet:\?)[^\s<>"'\\\x00-\x1f]+/gi;
const magnetHash = /^urn:(?:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})|btmh:1220[a-f0-9]{64})$/i;

function decodeList(raw: string): string {
  try {
    const binary = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
    return utf8.decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch {
    return "";
  }
}

function collect(text: string, links: Set<string>, allowList = true) {
  // Legacy Click'n'Load lists use commas. Leave commas in filenames and queries intact.
  const input = text.replace(/[,;](?=(?:(?:https?|ftps?|jdlist|jd):\/\/|magnet:\?))/gi, "\n")
    .replace(/^[\t ]*#.*$/gm, "");
  for (const match of input.matchAll(link)) {
    let value = match[0].replace(/^jd:\/\//i, "http://").replace(/&amp;/gi, "&");
    if (/^jdlist:/i.test(value)) {
      if (allowList) collect(decodeList(value.slice(9)), links, false);
      continue;
    }
    // Keep signed URLs byte-for-byte, including escaped characters and query ordering.
    value = value.replace(/^[a-z]+:/i, (s) => s.toLowerCase());
    try {
      const parsed = new URL(value);
      if (parsed.protocol === "magnet:") {
        if (!parsed.searchParams.getAll("xt").some((xt) => magnetHash.test(xt))) continue;
      } else if (!parsed.hostname || parsed.username || parsed.password) continue;
    } catch {
      continue;
    }
    links.add(value);
  }
}

/** URLs in paste order, without duplicates. Does not make any network requests. */
export function parseLinks(text: string): string[] {
  const links = new Set<string>();
  collect(text, links);
  return [...links];
}

function readJson(text: string, links: Set<string>) {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Die Linkliste enthält ungültiges JSON.");
  }
  // DownloadLinkStorable has a URL. CrawledLinkStorable wraps it in downloadLink.
  // Older package records can also contain the list in links or children.
  const visit = (item: unknown, depth: number) => {
    if (depth > 12) throw new Error("Zu viele verschachtelte Einträge in der Linkliste.");
    if (Array.isArray(item)) {
      for (const child of item) visit(child, depth + 1);
    } else if (item && typeof item === "object") {
      for (const [key, value] of Object.entries(item)) {
        if (/^(?:text|url|urls|downloadlink|links|children|packages)$/i.test(key)) visit(value, depth + 1);
      }
    } else if (typeof item === "string" && !/^CRYPTED:/i.test(item)) {
      collect(item, links);
    }
  };
  visit(data, 0);
}

function readBackup(bytes: Uint8Array, links: Set<string>) {
  // JDownloader saves a package as "00" and its links as "00_00", "00_01" etc.
  // Never extract to disk or open arbitrary files from an archive.
  let remaining = 64 * MiB;
  let count = 0;
  const entries = unzipSync(bytes, {
    filter: ({ name, originalSize }) => {
      if (!/^\d+(?:_\d+)?$/.test(name)) return false;
      remaining -= originalSize;
      if (++count > 50_000 || remaining < 0 || originalSize > 8 * MiB) {
        throw new Error("Die entpackte JDownloader-Liste ist zu groß.");
      }
      return true;
    },
  });
  for (const entry of Object.values(entries)) readJson(utf8.decode(entry), links);
}

/** Reads JD2 list archives, Folder Watch jobs, JD lists and plain text or magnet files. */
export async function parseContainer(file: File): Promise<string[]> {
  if (file.size > maxFile) throw new Error("Die Linkliste darf höchstens 32 MiB groß sein.");
  const ext = file.name.split(".").pop()?.toLowerCase();
  const links = new Set<string>();
  if (ext === "zip" || ext === "backup") {
    readBackup(new Uint8Array(await file.arrayBuffer()), links);
  } else if (ext === "dlc") {
    throw new Error("DLC-Dateien bitte über JDownloader öffnen.");
  } else {
    const text = (await file.text()).trim();
    if (ext === "json" || ((ext === "crawljob" || ext === "jdlist") && /^[{[]/.test(text))) {
      readJson(text, links);
    } else if (ext === "crawljob") {
      for (const m of text.matchAll(/^[\t ]*text[\t ]*=[\t ]*(.*)$/gim)) collect(m[1], links);
    } else {
      collect(text, links);
      if (ext === "jdlist" && !links.size) collect(decodeList(text), links, false);
    }
  }
  if (!links.size) throw new Error("Keine lesbaren Links gefunden. Geschützte Listen bitte mit JDownloader öffnen.");
  return [...links];
}
