import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { Icon, type IconName } from "../design/icons";
import { api, type BrowserIntegration, type IntegrationStatus } from "../lib/api";
import { getLanguage, t, tr } from "../lib/i18n";
import { toast } from "../lib/ui";
import { copyText } from "../lib/win";

/** Browsers the guide offers, in display order (ids match `prism_native_host::Browser::id`). */
const ORDER = ["chrome", "edge", "brave", "opera", "vivaldi", "helium", "thorium", "chromium", "firefox", "zen", "waterfox"] as const;
const SHORT: Record<string, string> = {
  chrome: "Chrome",
  edge: "Edge",
  brave: "Brave",
  opera: "Opera",
  vivaldi: "Vivaldi",
  helium: "Helium",
  thorium: "Thorium",
  chromium: "Chromium",
  firefox: "Firefox",
  zen: "Zen",
  waterfox: "Waterfox",
};
const PAGE: Record<string, string> = {
  chrome: "chrome://extensions",
  edge: "edge://extensions",
  brave: "brave://extensions",
  opera: "opera://extensions",
  vivaldi: "vivaldi://extensions",
  helium: "chrome://extensions",
  thorium: "chrome://extensions",
  chromium: "chrome://extensions",
  firefox: "about:debugging#/runtime/this-firefox",
  zen: "about:debugging#/runtime/this-firefox",
  waterfox: "about:debugging#/runtime/this-firefox",
};
/** Gecko browsers share the temporary add-on installation flow. */
const FIREFOX_FAMILY = ["firefox", "zen", "waterfox"];

const OS: "windows" | "mac" | "linux" = /Mac/i.test(navigator.userAgent) ? "mac" : /Linux/i.test(navigator.userAgent) ? "linux" : "windows";

/** Polls the integration status while mounted; `connected` turns true when the extension says hello. */
export function useExtensionStatus(intervalMs = 2000) {
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = () =>
      void api.integrationStatus().then(
        (s) => alive && setStatus(s),
        () => undefined,
      );
    tick();
    const timer = window.setInterval(tick, intervalMs);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [intervalMs]);
  return { status, connected: !!status?.extensionConnected };
}

function pickDefault(browsers: BrowserIntegration[]): string {
  const installed = ORDER.filter((id) => browsers.some((b) => b.browser === id && b.installed && b.supported !== false));
  return installed[0] ?? "chrome";
}

/** Guide to the unpacked GRABONAUT extension bundled with the app. */
export function BrowserConnect({ status, connected, hideOwnStatus }: { status: IntegrationStatus | null; connected: boolean; hideOwnStatus?: boolean }) {
  const browsers = useMemo(() => {
    const list = status?.browsers ?? [];
    const shown = ORDER.filter((id) => list.some((b) => b.browser === id && b.installed && b.supported !== false));
    return shown.length ? shown : (["chrome", "edge", "firefox"] as string[]);
  }, [status]);
  const [browser, setBrowser] = useState<string | null>(null);
  const current = browser ?? (status ? pickDefault(status.browsers) : "chrome");
  const firefox = FIREFOX_FAMILY.includes(current);
  const [folder, setFolder] = useState<string | null>(null);
  useEffect(() => {
    void api.extensionFolder(firefox).then(setFolder, () => setFolder(null));
  }, [firefox]);
  const name = SHORT[current] ?? current;
  const paste = OS === "mac" ? "⌘ V" : "Ctrl V";
  const openPage = async () => {
    const copied = await copyText(PAGE[current]);
    let opened = true;
    try {
      await api.openBrowser(current);
    } catch {
      opened = false;
    }
    toast(copied ? t("Address copied") : t("Type {address}", { address: PAGE[current] }), {
      kind: copied ? "success" : undefined,
      body: opened
        ? t("click the address bar, press {keys} and Enter.", { keys: paste })
        : t("Open {browser}, then click the address bar, press {keys} and Enter.", { browser: name, keys: paste }),
      ms: 6000,
    });
  };
  const copyFolder = async () => {
    if (folder && (await copyText(folder))) toast(t("Folder path copied"), { kind: "success", ms: 1800 });
  };
  const pasteHint =
    OS === "mac"
      ? tr("In the window that opens press {keys}, paste the path and press {enter}.", {
          keys: (
            <>
              <span className="kbd">⌘</span> <span className="kbd">⇧</span> <span className="kbd">G</span>
            </>
          ),
          enter: <span className="kbd">Return</span>,
        })
      : OS === "linux"
        ? tr("In the window that opens press {keys}, paste the path and press {enter}.", {
            keys: (
              <>
                <span className="kbd">Ctrl</span> <span className="kbd">L</span>
              </>
            ),
            enter: <span className="kbd">Enter</span>,
          })
        : // "Select Folder" is the system dialog's own button, in the system's language.
          tr("Paste the path into the folder field of the window that opens and press {button}.", { button: <b>Select Folder</b> });

  return (
    <div className="bconnect">
      <div className="bconnect__pick" role="radiogroup" aria-label={t("Your browser")}>
        {browsers.map((id) => (
          <button key={id} type="button" role="radio" aria-checked={id === current} className={`bchip${id === current ? " on" : ""}`} onClick={() => setBrowser(id)}>
            <Icon name="browser" size={14} /> {SHORT[id] ?? id}
          </button>
        ))}
      </div>

      <AnimatePresence mode="wait" initial={false}>
        {hideOwnStatus && connected ? null : connected ? (
          <motion.div
            key="ok"
            className="bstatus bstatus--ok"
            role="status"
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ type: "spring", stiffness: 420, damping: 26 }}
          >
            <span className="bstatus__icon">
              <Icon name="check" size={16} strokeWidth={2.4} />
            </span>
            <div>
              <b>{t("Connected!")}</b> {t("Downloads and videos from your browser now open in Prism.")}
              <div className="bstatus__sub">{t("Tip: pin the Prism icon next to the address bar (puzzle icon → pin).")}</div>
            </div>
          </motion.div>
        ) : (
          <motion.div key="wait" className="bstatus" role="status" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <span className="bstatus__spin" aria-hidden="true" />
            <div>
              {t("Waiting for the extension…")} <span className="text-tertiary">{t("this turns green as soon as it's installed.")}</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="bconnect__manual">
        {firefox && (
          <>
            <p className="t-small text-tertiary">{getLanguage() === "de" ? "Firefox entfernt temporäre Erweiterungen beim Neustart." : "Firefox removes temporary extensions when it restarts."}</p>
            <ol className="bsteps">
              <li className="bstep">
                <span className="bstep__n">1</span>
                <div className="bstep__txt">
                  <div className="bstep__t">{t("Open the add-ons debugging page")}</div>
                  <div className="bstep__d">
                    {tr("The button copies {address} and opens {browser} — click its address bar, press {keys} and {enter}.", {
                      address: <code className="selectable">{PAGE[current]}</code>,
                      browser: name,
                      keys: paste.split(" ").map((k, i) => (
                        <span key={k}>
                          {i > 0 && " "}
                          <span className="kbd">{k}</span>
                        </span>
                      )),
                      enter: <span className="kbd">Enter</span>,
                    })}
                  </div>
                </div>
                <button type="button" className="btn btn--sm" onClick={openPage}>
                  <Icon name="copy" size={14} /> {t("Copy & open {browser}", { browser: name })}
                </button>
              </li>
              <li className="bstep">
                <span className="bstep__n">2</span>
                <div className="bstep__txt">
                  <div className="bstep__t">{t("Click “{button}”", { button: "Load Temporary Add-on…" })}</div>
                  <div className="bstep__d">{t("It's in the “{section}” section of that page.", { section: `This ${name}` })}</div>
                </div>
                <FakeButton label="Load Temporary Add-on…" />
              </li>
              <li className="bstep bstep--wide">
                <span className="bstep__n">3</span>
                <div className="bstep__txt">
                  <div className="bstep__t">{t("Pick manifest.json in the Prism folder")}</div>
                  <div className="bstep__d">{pasteHint}</div>
                </div>
                <div className="howto__path bstep__full">
                  <span className="t-mono ellipsis selectable" title={folder ?? undefined}>
                    {folder ?? "…"}
                  </span>
                  <button type="button" className="btn btn--sm" disabled={!folder} onClick={copyFolder}>
                    <Icon name="copy" size={14} /> {t("Copy path")}
                  </button>
                  <button type="button" className="btn btn--sm btn--ghost" disabled={!folder} onClick={() => folder && void api.openPath(folder)}>
                    <Icon name="folder-open" size={14} /> {t("Show")}
                  </button>
                </div>
              </li>
            </ol>
          </>
        )}
        {!firefox && (
          <>
            <p className="t-small text-tertiary">
              {t("Without the store: load the folder Prism keeps up to date. A copy added this way doesn't update by itself — after a Prism update, click ↻ next to Prism on the extensions page.")}
            </p>
            <ol className="bsteps">
              <li className="bstep">
                <span className="bstep__n">1</span>
                <div className="bstep__txt">
                  <div className="bstep__t">{t("Open the extensions page")}</div>
                  <div className="bstep__d">
                    {tr("The button copies {address} and opens {browser}.", { address: <code className="selectable">{PAGE[current]}</code>, browser: name })}
                  </div>
                </div>
                <button type="button" className="btn btn--sm" onClick={openPage}>
                  <Icon name="copy" size={14} /> {t("Copy & open {browser}", { browser: name })}
                </button>
              </li>
              <li className="bstep">
                <span className="bstep__n">2</span>
                <div className="bstep__txt">
                  <div className="bstep__t">{t("Turn on {toggle}", { toggle: "Developer mode" })}</div>
                  <div className="bstep__d">{current === "edge" ? t("The switch is in the left sidebar of the page.") : t("The switch is in the top-right corner of the page.")}</div>
                </div>
                <FakeToggle />
              </li>
              <li className="bstep bstep--wide">
                <span className="bstep__n">3</span>
                <div className="bstep__txt">
                  <div className="bstep__t">{t("Click “{button}” and choose the Prism folder", { button: "Load unpacked" })}</div>
                  <div className="bstep__d">{pasteHint}</div>
                </div>
                <FakeButton label="Load unpacked" />
                <div className="howto__path bstep__full">
                  <span className="t-mono ellipsis selectable" title={folder ?? undefined}>
                    {folder ?? "…"}
                  </span>
                  <button type="button" className="btn btn--sm" disabled={!folder} onClick={copyFolder}>
                    <Icon name="copy" size={14} /> {t("Copy path")}
                  </button>
                  <button type="button" className="btn btn--sm btn--ghost" disabled={!folder} onClick={() => folder && void api.openPath(folder)}>
                    <Icon name="folder-open" size={14} /> {t("Show")}
                  </button>
                </div>
              </li>
            </ol>
          </>
        )}
      </div>
    </div>
  );
}

/** Miniature of the browser's Developer-mode switch, so people know what to look for. */
function FakeToggle() {
  return (
    <span className="bmini" aria-hidden="true">
      <span className="bmini__label">Developer mode</span>
      <span className="bmini__toggle" />
    </span>
  );
}

function FakeButton({ label, icon }: { label: string; icon?: IconName }) {
  return (
    <span className="bmini" aria-hidden="true">
      <span className="bmini__btn">
        {icon && <Icon name={icon} size={12} />} {label}
      </span>
    </span>
  );
}
