import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { IconButton } from "../components/IconButton";
import { Icon } from "../design/icons";
import { actions } from "../lib/actions";
import { api } from "../lib/api";
import { formatBytes } from "../lib/format";
import { t, tk } from "../lib/i18n";
import { canPause, canResume, displayName } from "../lib/present";
import { useApp } from "../lib/store";
import { attempt, useUi } from "../lib/ui";
import { win } from "../lib/win";
import { CollectorButton, openImport } from "./Importer";
import { Plus, Ellipsis } from "lucide-react";
import { openMenuAt } from "../components/MenuHost";
import { getLanguage } from "../lib/i18n";
import type { MenuEntry } from "../lib/ui";
import { keyLabel } from "../lib/platform";

/** Toolbar buttons Settings › Appearance can hide (#224, #222); Add URL, Resume, Pause and Delete
 *  always stay. */
export const TOOLBAR_TOOLS = [
  ["start-all", tk("Start all")],
  ["stop-all", tk("Stop all")],
  ["remove-completed", tk("Remove completed from the list")],
  ["queue", tk("Start and stop queue")],
  ["scheduler", tk("Scheduler")],
  ["grabber", tk("Site grabber")],
  ["batch", tk("Batch download")],
  ["model", tk("Download a model from Hugging Face")],
  ["limiter", tk("Speed limit")],
  ["mini", tk("Mini window")],
] as const;
export type ToolbarTool = (typeof TOOLBAR_TOOLS)[number][0];

export function Toolbar() {
  const selection = useApp((s) => s.selection);
  const sel = useApp(useShallow((s) => s.selection.map((id) => s.items[id]).filter(Boolean)));
  const view = useApp((s) => s.view);
  const queues = useApp((s) => s.queues);
  const limiter = useApp((s) => s.settings?.downloads.speedLimiterEnabled ?? false);
  const limit = useApp((s) => s.settings?.downloads.speedLimit ?? 0);
  const noTray = useApp((s) => s.settings?.general.hideTrayIcon ?? false);
  const hiddenTools = useApp((s) => s.settings?.appearance.hiddenTools);
  const compact = useApp((s) => s.settings?.appearance.compactView ?? false);
  const hasFinished = useApp((s) => Object.values(s.items).some((i) => i.status === "completed" && !i.trashed));
  // What "Start all" starts (as the core's resume_all picks them).
  const hasStartable = useApp((s) => Object.values(s.items).some((i) => !i.trashed && (i.status === "paused" || i.status === "failed" || i.status === "idle")));
  // What "Stop all" stops (running or waiting in a queue, as the core's pause_all picks them).
  const hasStoppable = useApp((s) => Object.values(s.items).some((i) => canPause(i.status)));
  const ui = useUi.getState;

  const queue = queues.find((q) => q.id === (view.kind === "queue" ? view.id : "main")) ?? queues[0];
  const anyResumable = sel.some((i) => canResume(i.status) || i.status === "queued");
  const anyPausable = sel.some((i) => canPause(i.status));
  // Buttons hidden in Settings › Appearance › Toolbar buttons (#224).
  const hidden = new Set(hiddenTools ?? []);
  const show = (id: ToolbarTool) => !hidden.has(id);

  const tools: MenuEntry[] = [];
  if (show("batch")) tools.push({icon:"batch", label:t("Batch download"), onSelect:()=>ui().openDialog({kind:"batch"})});
  if (show("grabber")) tools.push({icon:"grabber", label:t("Site grabber"), onSelect:()=>ui().openSheet({kind:"grabber"})});
  if (show("model")) tools.push({icon:"model", label:t("Download a model from Hugging Face"), onSelect:()=>void attempt(api.openWindow("model"))});
  if (show("queue") && queue) tools.push(
    {icon:"start-queue", label:t("Start {name}", { name: displayName(queue.name) }), disabled:queue.running, onSelect:()=>void attempt(api.startQueue(queue.id))},
    {icon:"stop-queue", label:t("Stop {name}", { name: displayName(queue.name) }), disabled:!queue.running, onSelect:()=>void attempt(api.stopQueue(queue.id))}
  );
  if (show("scheduler")) tools.push({icon:"scheduler", label:t("Scheduler"), onSelect:()=>ui().openSheet({kind:"scheduler", queueId:queue?.id})});
  if (show("mini")) tools.push({icon:"mini-mode", label:t("Mini window"), kbd:"Ctrl Shift M", onSelect:actions.toggleMini});
  if (show("remove-completed")) tools.push({icon:"delete-completed",label:t("Remove completed from the list"),disabled:!hasFinished,onSelect:()=>void attempt(api.removeCompleted(),t("Could not remove completed downloads"))});
  tools.push({icon:"link",label:t("Add URL"),onSelect:actions.openAddUrl});
  return (
    <header className="toolbar" data-tauri-drag-region role="toolbar" aria-label={t("Download actions")}>
      <button type="button" className="btn btn--primary new-task" onClick={()=>openImport()} data-tip={t("Add a download address")} data-kbd="Ctrl N">
        <Plus size={17} strokeWidth={2.5}/><span>{getLanguage()==="de" ? "Neuer Download" : "New download"}</span>
      </button>
      <CollectorButton />
      <div className="toolbar__tools" data-tauri-drag-region>
        {selection.length > 0 ? <>
          <IconButton icon="resume" label={t("Resume")} kbd="Space" disabled={!anyResumable} onClick={() => actions.resume(selection)} />
          <IconButton icon="pause" label={t("Pause")} kbd="Space" disabled={!anyPausable} onClick={() => actions.pause(selection)} />
          <IconButton icon="delete" label={t("Delete")} kbd="Del" onClick={() => actions.requestDelete(selection)} />
        </> : <>
          {show("start-all") && <IconButton icon="start-all" label={t("Start all")} disabled={!hasStartable} onClick={actions.resumeAll} />}
          {show("stop-all") && <IconButton icon="stop-all" label={t("Stop all")} disabled={!hasStoppable} onClick={actions.pauseAll} />}
        </>}
        <span className="tb-sep" />
        {show("scheduler") && <IconButton icon="scheduler" label={t("Scheduler")} onClick={()=>ui().openSheet({kind:"scheduler",queueId:queue?.id})}/>}
        {show("limiter") && <IconButton icon="speed-limiter" label={limiter ? t("Speed limiter on · {limit}", { limit: formatBytes(limit)+"/s" }) : t("Speed limiter off")} kbd="Ctrl L" pressed={limiter} onClick={()=>void actions.toggleLimiter()}/>}
      </div>
      <button type="button" className="tb-btn more-tools" data-tip={t("Tools")} aria-label={t("Tools")} onClick={e=>openMenuAt(e.currentTarget,tools)}><Ellipsis size={19}/></button>
      <span className="spacer" data-tauri-drag-region />
      <SearchBox />
      {/* Without a tray icon its Quit is gone, so the window has one (#60). */}
      {noTray && <IconButton icon="power" label={t("Quit Prism")} onClick={() => void api.quit()} />}
      {/* Settings is the gear at the bottom of the sidebar; without the sidebar it's here. */}
      {compact && <IconButton icon="options" label={t("Settings")} kbd="Ctrl ," onClick={() => ui().openSheet({ kind: "settings" })} />}
      <Caption />
    </header>
  );
}

function SearchBox() {
  const search = useApp((s) => s.search);
  const focusTick = useUi((s) => s.searchFocus);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusTick) {
      ref.current?.focus();
      ref.current?.select();
    }
  }, [focusTick]);
  return (
    <label className="input search">
      <Icon name="search" size={15} />
      <input
        ref={ref}
        value={search}
        placeholder={t("Search downloads")}
        aria-label={t("Search downloads")}
        onChange={(e) => useApp.getState().setSearch(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            useApp.getState().setSearch("");
            ref.current?.blur();
          }
          if (e.key === "ArrowDown") document.querySelector<HTMLElement>(".table__body")?.focus();
        }}
      />
      {search ? (
        <button type="button" className="search__clear" aria-label={t("Clear search")} onClick={() => useApp.getState().setSearch("")}>
          <Icon name="close" size={13} />
        </button>
      ) : (
        <span className="kbd">{keyLabel("Ctrl K")}</span>
      )}
    </label>
  );
}

function Caption() {
  const [max, setMax] = useState(false);
  useEffect(() => {
    let off: (() => void) | undefined;
    void win.isMaximized().then(setMax);
    void win.onResized(() => void win.isMaximized().then(setMax)).then((u) => (off = u));
    return () => off?.();
  }, []);
  return (
    <div className="caption">
      <button type="button" className="caption__btn" aria-label={t("Minimize")} onClick={() => void win.minimize()}>
        <Icon name="minimize" size={16} strokeWidth={1.25} />
      </button>
      <button type="button" className="caption__btn" aria-label={max ? t("Restore") : t("Maximize")} onClick={() => void win.toggleMaximize()}>
        <Icon name={max ? "restore" : "maximize"} size={14} strokeWidth={1.5} />
      </button>
      <button type="button" className="caption__btn caption__btn--close" aria-label={t("Close to tray")} onClick={() => void win.close()}>
        <Icon name="close" size={16} strokeWidth={1.4} />
      </button>
    </div>
  );
}
