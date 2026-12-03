// Offline reader for a standard DLC data block. Only the container owner's
// already-known content key is accepted. The 88-character service trailer is
// opaque, never used as a key, and never submitted anywhere.
import { parseLinks } from "./containers";

const maxBytes = 8 * 1024 * 1024;
const maxFields = 10_000;
const badFormat = "Die DLC-Datei ist beschädigt oder hat ein unbekanntes Format.";
const wrongKey = "DLC konnte nicht gelesen werden. Prüfe den Inhaltsschlüssel und die Datei.";
const utf8 = new TextDecoder("utf-8", { fatal: true });

function decode(raw: string): Uint8Array<ArrayBuffer> {
  const text = raw.replace(/[ \r\n\t]/g, "");
  if (!text.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new Error(badFormat);
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < out.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function readKey(raw: string): Uint8Array<ArrayBuffer> {
  const key = raw.length === 16 ? raw : raw.trim();
  if (!key.trim()) throw new Error("Zum lokalen Öffnen dieser DLC-Datei ist der passende Inhaltsschlüssel nötig.");
  if (/^[\x20-\x7e]{16}$/.test(key)) return new TextEncoder().encode(key);
  if (/^[a-f\d]{32}$/i.test(key)) return Uint8Array.from(key.match(/../g)!, pair => parseInt(pair, 16));
  if (/^[A-Za-z\d+/]{22}(?:==)?$/.test(key)) return decode(key);
  throw new Error("Der Inhaltsschlüssel muss 16 ASCII-Zeichen, 32 Hex-Zeichen oder 16 Byte in Base64 enthalten.");
}

async function decrypt(text: string, raw: string) {
  if (!globalThis.crypto?.subtle) throw new Error("WebCrypto ist hier nicht verfügbar.");
  const key = readKey(raw);
  try {
    const input = text.replace(/[ \r\n\t]/g, "");
    if (input.length <= 88 || !/^[A-Za-z0-9+/]{86,88}={0,2}$/.test(input.slice(-88))) throw new Error(badFormat);
    const cipher = decode(input.slice(0, -88));
    if (cipher.length % 16 || !cipher.length) throw new Error(badFormat);

    // In the DLC data format the content key is also the CBC IV. Some writers
    // pad the Base64 XML with zeros or spaces, while WebCrypto requires PKCS#7.
    // Append one encrypted full padding block so the API returns the complete
    // original plaintext. Strip only recognized padding before decoding XML.
    const aes = await crypto.subtle.importKey("raw", key, "AES-CBC", false, ["encrypt", "decrypt"]);
    const last = await crypto.subtle.encrypt({ name: "AES-CBC", iv: cipher.slice(-16) }, aes, new Uint8Array(0));
    const padded = new Uint8Array(cipher.length + 16);
    padded.set(cipher);
    padded.set(new Uint8Array(last), cipher.length);
    const bytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: key }, aes, padded));
    const count = bytes[bytes.length - 1];
    const end = count > 0 && count <= 16 && bytes.subarray(-count).every(b => b === count)
      ? bytes.length - count : bytes.length;
    const plain = utf8.decode(bytes.subarray(0, end)).replace(/\0+$/, "").trim();
    return plain.startsWith("<") ? plain : utf8.decode(decode(plain)).trim();
  } catch {
    // Do not echo any source data or distinguish cryptographic failure modes.
    throw new Error(wrongKey);
  } finally {
    key.fill(0);
  }
}

function readField(value: string) {
  if (!value || value.length > 65_536) throw new Error(badFormat);
  let url = value.trim();
  if (!/^(?:https?|ftps?|magnet):/i.test(url)) {
    try { url = utf8.decode(decode(url)).trim(); }
    catch { return; }
  }
  url = url.replace(/^[a-z]+:/i, s => s.toLowerCase());
  // The entire decoded field must be a URL. Never mine links from passwords,
  // descriptions, nested markup, generator URLs or local application commands.
  if (!/^(?:https?:\/\/|ftps?:\/\/|magnet:\?)/.test(url) || url.length > 32_768) return;
  const parsed = parseLinks(url);
  if (parsed.length === 1 && parsed[0] === url) return url;
}

function xmlLinks(xml: string) {
  // Restricted XML grammar shared by desktop and headless use. No DOM loading,
  // DTDs, external entities, stylesheets, or code execution from a container.
  const open = /<([A-Za-z_][\w.:-]*)(?:\s+[\w.:-]+\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))*\s*(\/?)>/y;
  const close = /<\/([A-Za-z_][\w.:-]*)\s*>/y;
  const path: string[] = [];
  const result = new Set<string>();
  let root = false, fields = 0, nodes = 0, pos = 0;
  const invalid = () => new Error(badFormat);
  if (/^<\?xml\s/i.test(xml)) {
    const end = xml.indexOf("?>");
    if (end < 0 || end > 512) throw invalid();
    pos = end + 2;
  }
  while (pos < xml.length) {
    if (xml.startsWith("<!--", pos)) {
      const end = xml.indexOf("-->", pos + 4);
      if (end < 0) throw invalid();
      pos = end + 3;
      continue;
    }
    if (xml[pos] !== "<") {
      const next = xml.indexOf("<", pos);
      const end = next < 0 ? xml.length : next;
      if (!path.length && xml.slice(pos, end).trim()) throw invalid();
      pos = end;
      continue;
    }
    if (xml.startsWith("</", pos)) {
      close.lastIndex = pos;
      const tag = close.exec(xml);
      if (!tag || path.pop() !== tag[1]) throw invalid();
      pos = close.lastIndex;
      continue;
    }
    open.lastIndex = pos;
    const tag = open.exec(xml);
    if (!tag || ++nodes > 150_000 || path.length >= 40) throw invalid();
    if (!path.length) {
      if (root || tag[1] !== "dlc") throw invalid();
      root = true;
    }
    pos = open.lastIndex;
    if (tag[2]) continue;
    path.push(tag[1]);
    if (tag[1] !== "url" || path.join("/") !== "dlc/content/package/file/url") continue;
    if (++fields > maxFields) throw new Error("Die DLC-Datei enthält mehr als 10.000 Einträge.");
    const cdata = xml.startsWith("<![CDATA[", pos);
    if (cdata) pos += 9;
    const end = xml.indexOf(cdata ? "]]>" : "<", pos);
    if (end < 0 || end - pos > 65_536) throw invalid();
    const raw = xml.slice(pos, end);
    pos = end + (cdata ? 3 : 0);
    if (!xml.startsWith("</url", pos)) throw invalid();
    const link = readField(cdata ? raw : raw.replace(/&amp;/g, "&"));
    if (link) result.add(link);
  }
  if (path.length || !root) throw invalid();
  if (!result.size) throw new Error("Die DLC-Datei enthält keine lesbaren Download-Links.");
  return [...result];
}

/** Read only URL fields. Plaintext DLC XML needs no key. No remote fallback. */
export async function openLocalDlc(file: File, contentKey = ""): Promise<string[]> {
  if (!file.size || file.size > maxBytes) throw new Error("DLC-Dateien dürfen nicht leer oder größer als 8 MiB sein.");
  const text = (await file.text()).trim();
  if (text.startsWith("<")) return xmlLinks(text);
  const xml = await decrypt(text, contentKey);
  return xmlLinks(xml);
}
