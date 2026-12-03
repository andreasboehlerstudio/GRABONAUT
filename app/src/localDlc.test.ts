import { describe, expect, it, vi } from "vitest";
import { openLocalDlc } from "./localDlc";

const enc = new TextEncoder();
const rawKey = "fixture-12345678";
const key = enc.encode(rawKey);
const asBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const b64 = (text: string) => asBase64(enc.encode(text));
const asFile = (text: string) => new File([text], "mine.dlc");
const first = "https://host.example/über.zip?a=1&b=2#frag";
const second = "ftp://files.example/a.tar.gz";
const magnet = "magnet:?xt=urn:btih:" + "3".repeat(40);
const wrap = (content: string) =>
  '<?xml version="1.0" encoding="UTF-8"?><dlc><header><generator><url>https://ignored.example</url></generator></header>' +
  '<content><package name="demo" category="test">' + content + '</package></content></dlc>';
const doc = wrap([first, first, second, magnet].map(url =>
  "<file><url>" + b64(url) + "</url><filename>https://ignored.example/a</filename><size>MQ==</size></file>").join(""));

// Generate a new fixture using a local test key, with no real service trailer.
async function fixture(padding: "zero" | "space" | "pkcs" = "zero") {
  const aes = await crypto.subtle.importKey("raw", key, "AES-CBC", false, ["encrypt"]);
  const raw = b64(doc);
  const input = padding === "pkcs" ? raw : raw.padEnd(Math.ceil(raw.length / 16) * 16, padding === "space" ? " " : "\0");
  const bytes = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: key }, aes, enc.encode(input)));
  const cipher = padding === "pkcs" ? bytes : bytes.slice(0, -16);
  return asBase64(cipher) + asBase64(crypto.getRandomValues(new Uint8Array(64)));
}

describe("local DLC data with the owner's supplied content key", () => {
  it("reads the three key encodings and common data padding variants, entirely offline", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network disabled"));
    try {
      const hex = Array.from(key, b => b.toString(16).padStart(2, "0")).join("");
      for (const [padding, supplied] of [["zero", rawKey], ["space", hex], ["pkcs", b64(rawKey)]] as const) {
        const wrapped = (await fixture(padding)).replace(/.{64}/g, "$&\r\n");
        expect(await openLocalDlc(asFile("\ufeff" + wrapped), supplied)).toEqual([first, second, magnet]);
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });

  it("reads plaintext XML, CDATA and encoded URLs, ignoring metadata and credentials", async () => {
    const xml = wrap('<!-- <file><url>https://ignored.example</url></file> -->' +
      '<file><url>https://host.example/download?a=1&amp;b=2</url><password>hidden</password></file>' +
      '<file><url><![CDATA[' + second + ']]></url></file>' +
      '<file><url>' + b64(first) + '</url></file>' +
      '<file><url>' + b64("https://username:password@host.example/private") + '</url></file>' +
      '<file><url>' + b64("javascript:alert(1)") + '</url></file>');
    expect(await openLocalDlc(asFile(xml))).toEqual(["https://host.example/download?a=1&b=2", second, first]);
  });

  it("fails closed on missing, malformed or wrong keys and broken ciphertext", async () => {
    const text = await fixture();
    await expect(openLocalDlc(asFile(text))).rejects.toThrow(/Inhaltsschlüssel/);
    await expect(openLocalDlc(asFile(text), "bad")).rejects.toThrow(/16 ASCII/);
    await expect(openLocalDlc(asFile(text), "wrong---12345678")).rejects.toThrow(/Prüfe/);
    await expect(openLocalDlc(asFile(text.slice(4)), rawKey)).rejects.toThrow(/Prüfe/);
    await expect(openLocalDlc(asFile("!!!" + text), rawKey)).rejects.toThrow(/Prüfe/);
    await expect(openLocalDlc(asFile("invalid"), rawKey)).rejects.toThrow(/Prüfe/);
  });

  it("rejects malformed markup, DTDs, nested URLs and files with no supported downloads", async () => {
    for (const raw of [
      doc.replace("</package>", ""), doc + doc, "<!DOCTYPE dlc>" + doc,
      wrap("<file><url><b>https://example.org</b></url></file>"),
      wrap("<file><url>file:///private</url></file>"), wrap("<url>https://wrong-level.example</url>"),
      "<dlc>" + "<a>".repeat(42), "<dlc><!--", "<dlc><content></dlc>",
    ]) await expect(openLocalDlc(asFile(raw))).rejects.toThrow();
  });

  it("checks file and entry limits before returning any links", async () => {
    await expect(openLocalDlc({ size: 8 * 1024 ** 2 + 1 } as File)).rejects.toThrow(/8 MiB/);
    await expect(openLocalDlc(asFile(""))).rejects.toThrow(/8 MiB/);
    await expect(openLocalDlc(asFile(wrap("<file><url>https://host.example/a</url></file>".repeat(10_001))))).rejects.toThrow(/10.000/);
  });
});
