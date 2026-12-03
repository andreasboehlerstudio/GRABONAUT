import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import {
  ArrowRight, ArrowRightLeft, Box, CircleAlert, ClipboardPaste, FileArchive,
  FileDown, FileUp, FolderOpen, KeyRound, Link2, LoaderCircle, Magnet, ShieldCheck, Video, X,
} from "lucide-react";
import { Modal } from "../components/Modal";
import { parseContainer, parseLinks } from "../containers";
import { api, inTauri, type TorrentMeta, type TorrentSource } from "../lib/api";
import { formatBytes } from "../lib/format";
import { getLanguage } from "../lib/i18n";
import { bytesToBase64, categoryForFiles } from "../lib/present";
import { hexEncode } from "../lib/route";
import { useApp } from "../lib/store";
import { toast } from "../lib/ui";
import { pickFile, readClipboardText } from "../lib/win";
import { importPlan, linkKind, providerEligible, type ImportMode, type Route } from "./importRoutes";
import { handoff, labels, type Provider } from "./importServices";
import "../styles/importer.css";

type Request = { id: number; mode: ImportMode; files: File[]; text: string };
const useImport = create<{ request: Request | null }>(() => ({ request: null }));
let serial = 0;

export function openImport(mode: ImportMode = "links", files: File[] = [], text = "") {
  useImport.setState({ request: { id: ++serial, mode, files, text } });
}

export function Importer() {
  const request = useImport(s => s.request);
  return request ? <ImportDialog key={request.id} request={request} /> : null;
}

// Large JD lists may contain thousands of video pages or magnets. Each opens
// its own native window. Keep the rest selected for the next group.
const windowLimit = 5;
const fileInput = ".txt,.urls,.url,.jdlist,.crawljob,.json,.zip,.backup,.magnet,.dlc,.ccf,.rsdf,.torrent";
const say = (de: string, en: string) => getLanguage() === "de" ? de : en;
const desktop = () => say("Diese Funktion ist in der Desktop-App verfügbar.", "This feature requires the desktop app.");
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])].join("\n");
const web = (raw: string) => /^https?:\/\//i.test(raw);

async function native<T>(command: string, args: Record<string, unknown>) {
  if (!inTauri) throw new Error(desktop());
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

async function openRoute({ kind, urls }: Route) {
  const url = urls[0];
  if (kind === "torrent") await api.openWindow("torrent", hexEncode(url));
  else if (kind === "video") {
    const info = await api.openVideoUrl(url);
    // The desktop core emits VideoRequested. Browser previews have no event bus for this.
    if (!inTauri && info?.id) await api.openWindow("video", info.id);
  } else if (urls.length > 1) await api.batchFromText(urls.join("\n"));
  else await api.addUrl({ url });
}

function ImportDialog({ request }: { request: Request }) {
  const [mode, setMode] = useState(request.mode);
  const [text, setText] = useState(request.text);
  const [provider, setProvider] = useState<Provider>("realdebrid");
  const [token, setToken] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [pending, setPending] = useState<File[]>([]);
  const [skip, setSkip] = useState(new Set<string>());
  const [torrent, setTorrent] = useState<{ meta: TorrentMeta; source: TorrentSource } | null>(null);
  const [included, setIncluded] = useState(new Set<number>());
  const [visible, setVisible] = useState(75);
  const fileRef = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const cancel = useRef(false);
  const active = () => useImport.getState().request === request;
  const close = () => { if (active()) useImport.setState({ request: null }); };
  const links = useMemo(() => parseLinks(text), [text]);
  const attachment = pending[0];
  const localTorrent = !!attachment && /\.torrent$/i.test(attachment.name);
  const encrypted = !!attachment && !localTorrent;
  const dlc = encrypted && /\.dlc$/i.test(attachment.name);
  const external = encrypted || (!localTorrent && mode === "hoster");
  const target: Provider = encrypted && (!dlc || provider !== "jd") ? "premiumize" : provider;
  const jd = target === "jd";
  const needsKey = external && !jd;
  const selected = links.filter(s => !skip.has(s));
  const plan = !external && !attachment ? importPlan(selected, mode) : [];
  const picked = torrent?.meta.files.filter(f => included.has(f.index)) ?? [];
  const tabs = [
    ["links", Link2, say("Links", "Links")],
    ["video", Video, say("Video & Stream", "Video & stream")],
    ["torrent", Magnet, say("Torrent", "Torrent")],
    ["hoster", ArrowRightLeft, say("Hoster", "Hosters")],
    ["container", FileArchive, say("Import", "Import")],
  ] as const;
  const resetAuth = () => { setToken(""); setConsent(false); };
  const updateText = (value: string) => {
    setText(value);
    setError("");
    setConsent(false);
    setVisible(75);
    setSkip(new Set());
  };
  const switchMode = (next: ImportMode) => {
    setMode(next);
    resetAuth();
    setError("");
    if (next !== "container") requestAnimationFrame(() => area.current?.focus());
  };
  const changeProvider = (next: Provider) => {
    setProvider(next);
    resetAuth();
    setError("");
  };
  const advance = () => {
    setPending(q => q.slice(1));
    setTorrent(null);
    resetAuth();
    setError("");
    setMode("links");
  };
  const run = async (name: string, action: () => Promise<void>) => {
    if (busy) return;
    cancel.current = false;
    setError("");
    setBusy(name);
    try { await action(); }
    catch (e) { setError(message(e)); }
    finally { setBusy(""); }
  };

  const read = (files: File[]) => run(say("Lese Dateien …", "Reading files…"), async () => {
    const queue: File[] = [];
    const imported: string[] = [];
    const errors: string[] = [];
    for (const file of files) {
      if (/\.(dlc|ccf|rsdf|torrent)$/i.test(file.name)) queue.push(file);
      else {
        try {
          const local = await parseContainer(file);
          for (const raw of local) imported.push(raw);
        } catch (e) { errors.push(file.name + " · " + message(e)); }
      }
    }
    if (imported.length) updateText(merge(links, imported));
    if (queue.length) {
      setPending(queue);
      setProvider("jd");
      resetAuth();
    }
    if (imported.length || queue.length) setMode("links");
    setError(errors.join("\n"));
  });
  const loaded = useRef(false);
  useEffect(() => {
    if (!loaded.current && request.files.length) {
      loaded.current = true;
      void read(request.files);
    }
  }, [request]);

  // Native dialogs pass a path to the existing torrent window. A browser drop
  // exposes only the bytes. Inspect those here and let the user pick the files.
  useEffect(() => {
    if (!localTorrent || !attachment) return;
    let stale = false;
    void (async () => {
      if (!inTauri) throw new Error(desktop());
      if (attachment.size > 32 * 1024 ** 2) throw new Error(say("Die Torrent-Datei ist größer als 32 MiB.", "The torrent file exceeds 32 MiB."));
      const source: TorrentSource = { type: "file", value: bytesToBase64(new Uint8Array(await attachment.arrayBuffer())) };
      const meta = await api.inspectTorrent(source);
      if (!stale) {
        setTorrent({ meta, source });
        setIncluded(new Set(meta.files.map(f => f.index)));
      }
    })().catch(e => { if (!stale) setError(message(e)); });
    return () => { stale = true; };
  }, [attachment, localTorrent]);

  const chooseTorrent = () => run(say("Datei wählen …", "Select file…"), async () => {
    if (!inTauri) throw new Error(desktop());
    const path = await pickFile([{ name: "BitTorrent", extensions: ["torrent"] }]);
    if (!path) return;
    await api.openWindow("torrent", hexEncode(path));
    if (!links.length) close();
  });

  const handleAttachment = async () => {
    if (localTorrent && torrent) {
      await api.addTorrent({
        source: torrent.source, name: torrent.meta.name,
        size: picked.reduce((sum, f) => sum + f.size, 0),
        onlyFiles: picked.length === torrent.meta.files.length ? null : picked.map(f => f.index),
        category: categoryForFiles(picked, useApp.getState().categories), mode: { type: "now" },
      });
      toast(say("Torrent hinzugefügt", "Torrent added"), { kind: "success", body: torrent.meta.name });
    } else if (encrypted) {
      const limit = jd ? 8 : 4;
      if (attachment.size > limit * 1024 ** 2) throw new Error(say("Datei zu groß. Maximum ", "File too large. Maximum ") + limit + " MiB.");
      const bytes = Array.from(new Uint8Array(await attachment.arrayBuffer()));
      const original = await handoff(native, target, consent, token, { filename: attachment.name, bytes });
      if (!jd) {
        updateText(merge(links, original));
        advance();
        return;
      }
      toast(say("An JDownloader übergeben", "Sent to JDownloader"), { kind: "success", body: attachment.name });
    }
    if (pending.length > 1 || links.length) advance();
    else close();
  };

  const handleHoster = async () => {
    if (jd) {
      await handoff(native, target, consent, token, { urls: selected });
      toast(say("An JDownloader übergeben", "Sent to JDownloader"), { kind: "success" });
      const rest = links.filter(url => skip.has(url));
      if (!rest.length) close();
      else { updateText(rest.join("\n")); switchMode("links"); }
      return;
    }
    // Keep successful results even if a subsequent call fails. Unprocessed links
    // stay visible and unchecked. Never silently fall back to a direct download.
    const resolved: string[] = [];
    const done = new Set<string>();
    let failure = "";
    for (const url of selected) {
      if (!active() || cancel.current) break;
      setBusy(labels[target] + " · " + (done.size + 1) + " / " + selected.length);
      try {
        const urls = await handoff(native, target, consent, token, { urls: [url] });
        resolved.push(...urls);
        done.add(url);
      } catch (e) {
        failure = message(e);
        break;
      }
      // Real-Debrid permits 250 requests/min. Other providers accept this cadence too.
      if (done.size < selected.length) await new Promise(r => window.setTimeout(r, 260));
    }
    if (done.size) {
      const rest = links.filter(url => !done.has(url));
      updateText(merge(resolved, rest));
      const direct = new Set(resolved);
      setSkip(new Set(rest.filter(url => !direct.has(url))));
      switchMode("links");
      toast(say("Direktlinks bereit", "Direct links ready"), { kind: "success", body: labels[target] + " · " + direct.size });
    }
    if (failure) setError(failure);
  };

  const handleLocal = async () => {
    const done = new Set<string>();
    try {
      for (const route of plan.slice(0, windowLimit)) {
        if (!active()) return;
        await openRoute(route);
        route.urls.forEach(url => done.add(url));
      }
    } finally {
      if (done.size) {
        const rest = links.filter(url => !done.has(url));
        if (rest.length) {
          setText(rest.join("\n"));
          setSkip(new Set(rest.filter(url => skip.has(url))));
        } else close();
      }
    }
  };

  const invalid = (() => {
    if (attachment || !selected.length) return "";
    if (mode === "hoster" && !selected.every(providerEligible))
      return say("Wähle für Hoster nur Weblinks ohne Torrents aus.", "Select only non-torrent web links for hosters.");
    if (mode === "torrent" && selected.some(s => linkKind(s, mode) !== "torrent"))
      return say("Hier sind nur Magnet-Links und .torrent-URLs möglich. Für gemischte Listen nutze „Links“.", "Choose magnet links or .torrent URLs here. Use Links for mixed lists.");
    if (mode === "video" && selected.some(s => !web(s) || linkKind(s, mode) === "torrent"))
      return say("Wähle Weblinks zu Videos oder Streams aus. Gemischte Listen öffnest du unter „Links“.", "Select video or stream URLs. Use Links for mixed lists.");
    if (mode === "hoster" && jd && selected.length > 1000)
      return say("JDownloader nimmt bis zu 1.000 Links pro Übergabe an.", "JDownloader accepts up to 1,000 links at a time.");
    return "";
  })();
  const ready = !busy && !invalid && (localTorrent ? picked.length > 0 : encrypted || selected.length > 0)
    && (!external || (inTauri && consent && (!needsKey || !!token.trim())));
  const submit = () => {
    if (!ready) return;
    void run(say("Wird verarbeitet …", "Working…"), async () => {
      try {
        if (attachment) await handleAttachment();
        else if (external) await handleHoster();
        else await handleLocal();
      } finally {
        if (external) resetAuth();
      }
    });
  };
  const label = localTorrent ? say("Torrent starten", "Start torrent")
    : external ? jd ? say("An JDownloader senden", "Send to JDownloader")
      : encrypted ? say("Container auslesen", "Read container") : say("Links auflösen", "Resolve links")
    : mode === "video" ? say("Qualität wählen", "Choose quality")
    : mode === "torrent" ? say("Dateien auswählen", "Choose files")
    : say("Weiter", "Continue");

  const checked = localTorrent ? picked.length : selected.length;
  const total = localTorrent ? torrent?.meta.files.length || 0 : links.length;
  const toggleAll = () => {
    setConsent(false);
    if (localTorrent) setIncluded(new Set(checked === total ? [] : torrent?.meta.files.map(f => f.index)));
    else setSkip(new Set(checked === total ? links : []));
  };
  const preview = (children: ReactNode) => (
    <section className="imp-preview">
      <div className="imp-row imp-top">
        <label className="imp-row">
          <input type="checkbox" checked={checked === total}
            ref={el => { if (el) el.indeterminate = checked > 0 && checked < total; }}
            onChange={toggleAll} />
          {checked} / {total} {say("ausgewählt", "selected")}
        </label>
        {localTorrent && <span>{formatBytes(picked.reduce((sum, f) => sum + f.size, 0))}</span>}
      </div>
      <div className="imp-results">
        {children}
        {visible < total && <button className="imp-more" onClick={() => setVisible(v => v + 100)}>{say("Mehr anzeigen", "Show more")} · {total - visible}</button>}
      </div>
    </section>
  );
  const feedback = error || invalid || (!attachment && text.trim() && !links.length
    ? say("Keine gültigen Links gefunden. Prüfe die Adresse oder den Magnet-Hash.", "No valid links found. Check the address or magnet hash.") : "");
  const hint = mode === "video" ? say("YouTube, Videoseiten, HLS (.m3u8) und DASH (.mpd). Die Qualität wählst du im nächsten Schritt.", "YouTube, video pages, HLS (.m3u8) and DASH (.mpd). Choose quality in the next step.")
    : mode === "torrent" ? say("Wähle vor dem Start die gewünschten Dateien aus.", "Select the files to include before starting.")
    : mode === "hoster" ? say("Wähle den Dienst für deine One-Click-Hoster-Links.", "Choose a service for your file-hosting links.")
    : say("Direktlinks, Videos und Torrents werden getrennt geöffnet.", "Direct links, videos and torrents open separately.");
  const queueName = attachment ? attachment.name : "";

  return (
    <Modal open title={say("Downloads hinzufügen", "Add downloads")} icon={<FileDown size={19} className="text-accent" />}
      width={636} className="imp" initialFocus="textarea, [data-autofocus]"
      onClose={() => { if (!busy) close(); }}
      footer={<>
        {busy && <span role="status" className="imp-busy imp-row"><LoaderCircle size={15} className="anim-spin" />{busy}</span>}
        <span className="spacer" />
        {busy && needsKey && !attachment && selected.length > 1
          ? <button className="btn btn--ghost" onClick={() => { cancel.current = true; setBusy(say("Stoppe nach dieser Anfrage …", "Stopping after this request…")); }}>{say("Stoppen", "Stop")}</button>
          : <button className="btn btn--ghost" disabled={!!busy} onClick={close}>{say("Abbrechen", "Cancel")}</button>}
        <button className="btn btn--primary" disabled={!ready} onClick={submit}>{label}<ArrowRight size={15} /></button>
      </>}>
      <fieldset className="imp-body" disabled={!!busy} onKeyDown={e => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); submit(); }
      }}>
        {!attachment && <div className="imp-tabs" role="group" aria-label={say("Quellen", "Sources")}>
          {tabs.map(([id, Icon, title]) => (
            <button type="button" key={id} aria-pressed={mode === id} onClick={() => switchMode(id)}>
              <Icon size={16} />{title}
            </button>
          ))}
        </div>}
        <input type="file" ref={fileRef} hidden multiple accept={mode === "torrent" ? ".magnet" : fileInput} onChange={e => {
          const files = Array.from(e.currentTarget.files || []);
          e.currentTarget.value = "";
          if (files.length) void read(files);
        }} />

        {attachment ? <div className="imp-attachment imp-row">
          {localTorrent ? <Magnet size={22} /> : <Box size={22} />}
          <div><strong className="ellipsis">{queueName}</strong>
            <small>{formatBytes(attachment.size)}{pending.length > 1 && " · +" + (pending.length - 1) + " " + say("weitere", "more")}</small>
          </div>
          <button className="btn btn--ghost" aria-label={say("Datei entfernen", "Remove file")} onClick={advance}><X size={15} /></button>
        </div> : mode === "container" ? (
          <button className="imp-drop" data-autofocus onClick={() => fileRef.current?.click()}
            onDragOver={e => { e.preventDefault(); e.stopPropagation(); }}
            onDrop={e => { e.preventDefault(); e.stopPropagation(); void read(Array.from(e.dataTransfer.files)); }}>
            <FileUp size={26} strokeWidth={1.7} />
            <strong>{say("Dateien auswählen oder hier ablegen", "Choose files or drop them here")}</strong>
            <span>{say("JDownloader-Listen", "JDownloader lists")} · ZIP / BACKUP · CRAWLJOB · JDLIST · JSON · TXT</span>
            <span>DLC · CCF · RSDF · MAGNET · TORRENT</span>
          </button>
        ) : (
          <>
            <div className="imp-row imp-head">
              <label htmlFor="imp-url">{mode === "torrent" ? say("Magnet-Link oder Torrent-URL", "Magnet link or torrent URL")
                : mode === "video" ? say("Video- oder Stream-URL", "Video or stream URL")
                : say("Adressen", "Addresses")}</label>
              <button className="imp-row" onClick={() => void run(say("Einfügen …", "Pasting…"), async () => {
                const raw = await readClipboardText();
                if (raw.trim()) { updateText([text.trim(), raw.trim()].filter(Boolean).join("\n")); area.current?.focus(); }
                else setError(say("Kein Text in der Zwischenablage.", "No text on the clipboard."));
              })}><ClipboardPaste size={14} />{say("Einfügen", "Paste")}</button>
            </div>
            <textarea ref={area} id="imp-url" value={text} onChange={e => updateText(e.target.value)} spellCheck={false}
              placeholder={mode === "torrent" ? "magnet:?xt=urn:btih:…" : mode === "video" ? "https://www.youtube.com/watch?v=…" : say("Einen oder mehrere Links einfügen …", "Paste one or more links…")} />
            <p className="imp-help">{hint}</p>
            {mode === "torrent" && <div className="imp-row imp-choose">
              <button className="btn" onClick={chooseTorrent}><FolderOpen size={15} />{say(".torrent öffnen", "Open .torrent")}</button>
              <button className="btn" onClick={() => fileRef.current?.click()}><Magnet size={15} />{say(".magnet importieren", "Import .magnet")}</button>
            </div>}
          </>
        )}
        {mode === "container" && !attachment && <p className="imp-help">{say("Listen werden lokal gelesen. Bei verschlüsselten Containern bestimmst du, welcher Dienst die Datei erhält.", "Lists are read locally. For encrypted containers you choose which service receives the file.")}</p>}

        {localTorrent && !torrent && !error && <p role="status">{say("Lese Torrent-Metadaten …", "Reading torrent metadata…")}</p>}
        {localTorrent && torrent && preview(torrent.meta.files.slice(0, visible).map(f => (
          <label className="imp-item" key={f.index}>
            <input type="checkbox" checked={included.has(f.index)} onChange={() => {
              const next = new Set(included);
              if (next.has(f.index)) next.delete(f.index); else next.add(f.index);
              setIncluded(next);
            }} />
            <span title={f.path}>{f.path}</span><small>{formatBytes(f.size)}</small>
          </label>
        )))}
        {!attachment && links.length > 0 && preview(links.slice(0, visible).map(raw => {
          const kind = linkKind(raw, mode);
          const Pic = kind === "video" ? Video : kind === "torrent" ? Magnet : Link2;
          return <label className="imp-item" key={raw}>
            <input type="checkbox" checked={!skip.has(raw)} onChange={() => {
              const next = new Set(skip);
              if (next.has(raw)) next.delete(raw); else next.add(raw);
              setSkip(next); setConsent(false); setError("");
            }} />
            <span title={raw}>{raw}</span>
            <small className="imp-row"><Pic size={13} />{kind === "video" ? "Video" : kind === "torrent" ? "Torrent" : external ? "Hoster" : say("Datei", "File")}</small>
          </label>;
        }))}
        {plan.length > windowLimit && <p className="imp-help">
          {say("Es öffnen sich bis zu fünf Fenster gleichzeitig. Die übrigen Links bleiben für den nächsten Schritt ausgewählt.",
            "Up to five windows open at a time. The remaining links stay selected for the next step.")}
        </p>}
        {external && <>
          {!inTauri && <p className="imp-help">{desktop()}</p>}
          <div className="imp-fields">
            <label>{say("Dienst", "Service")}
              <select value={target} onChange={e => changeProvider(e.target.value as Provider)} data-autofocus>
                {(Object.keys(labels) as Provider[]).filter(id => !encrypted || id === "premiumize" || (id === "jd" && dlc)).map(id =>
                  <option key={id} value={id}>{labels[id]}</option>)}
              </select>
            </label>
            {needsKey && <label>{say("API-Schlüssel", "API key")}
              <span className="imp-secret"><KeyRound size={15} />
                <input type="password" disabled={!inTauri} spellCheck={false} autoComplete="off" value={token} placeholder={say("Wird nicht gespeichert", "Never saved")}
                  onChange={e => { setToken(e.target.value); setConsent(false); setError(""); }} />
              </span>
            </label>}
          </div>
          <label className="imp-consent">
            <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
            <span>{encrypted ? jd
              ? say("Ich übergebe die DLC-Datei an den lokalen JDownloader. Die Links erscheinen dort im Linksammler.", "Send the DLC file to local JDownloader. The links will appear in its LinkGrabber.")
              : say("Ich sende die gesamte Datei an Premiumize. Anschließend prüfe ich die enthaltenen Links hier.", "Send the entire file to Premiumize, then review its links here.")
              : jd ? say("Ich übergebe die ausgewählten Links an den lokalen JDownloader über Click’n’Load.", "Send the selected links to local JDownloader via Click’n’Load.")
              : say("Ich sende die ausgewählten Links zur Auflösung an ", "Send the selected links for resolution to ") + labels[target] + "."}</span>
            <ShieldCheck size={16} />
          </label>
        </>}
        {feedback && <div role="alert" className="imp-feedback"><CircleAlert size={15} /><span>{feedback}</span></div>}
      </fieldset>
    </Modal>
  );
}
