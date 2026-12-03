import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { BrandTile } from "../components/LogoMark";
import { openMenuAt } from "../components/MenuHost";
import { Settings2, Puzzle, Sun, Moon, FolderOpen } from "lucide-react";
import { Icon, type IconName } from "../design/icons";
import { patchSettings } from "../lib/actions";
import { api } from "../lib/api";
import { t, getLanguage } from "../lib/i18n";
import { categoryIcon, displayName } from "../lib/present";
import { type AppState, counts, useApp, type View } from "../lib/store";
import { openTools, selectedMediaPaths } from "../lib/tools";
import { attempt, useUi } from "../lib/ui";
import { openFolderLabel } from "../lib/platform";

const same = (a: View, b: View) => a.kind === b.kind && ("id" in a ? a.id : "") === ("id" in b ? b.id : "");

function NavItem({ view, icon, label, extra, onContext }: { view: View; icon: IconName; label: string; extra?: ReactNode; onContext?: (e: React.MouseEvent) => void }) {
  const current = useApp((s) => same(s.view, view));
  return (
    <button
      type="button"
      className="side-item"
      aria-current={current ? "true" : undefined}
      onClick={() => useApp.getState().setView(view)}
      onContextMenu={
        onContext &&
        ((e) => {
          e.preventDefault();
          onContext(e);
        })
      }
    >
      <Icon name={icon} size={16} />
      <span className="side-item__label">{label}</span>
      {extra}
    </button>
  );
}

const Count = ({ n }: { n: number }) => <span className="count">{n}</span>;

/** A Tools entry: opens the Tools window (with the selected finished media files, if any). */
function ToolItem({ icon, label, tab }: { icon: IconName; label: string; tab: "convert" | "shrink" }) {
  return (
    <button type="button" className="side-item" onClick={() => openTools({ tab, paths: selectedMediaPaths() })}>
      <Icon name={icon} size={16} />
      <span className="side-item__label">{label}</span>
    </button>
  );
}

export function Sidebar() {
  const items = useApp((s) => s.items);
  const c = useMemo(() => counts({ items } as AppState), [items]);
  const categories = useApp((s) => s.categories);
  const showCategories = useApp((s) => s.settings?.appearance.showCategories ?? true);
  // A category hidden from the sidebar can't stay the view nobody can leave by its own entry.
  useEffect(() => {
    if (!showCategories && useApp.getState().view.kind === "category") useApp.getState().setView({ kind: "all" });
  }, [showCategories]);
  const queues = useApp((s) => s.queues);
  const projects = useApp((s) => s.grabberProjects);
  const ui = useUi.getState;
  // The list scrolls without a scrollbar: a soft fade at an edge says there's more there (with
  // the Tools section, Grabber and Trash can be below the edge in a small window).
  const navRef = useRef<HTMLElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  const [moreAbove, setMoreAbove] = useState(false);
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const check = () => {
      setMoreAbove(nav.scrollTop > 2);
      setMoreBelow(nav.scrollTop + nav.clientHeight < nav.scrollHeight - 2);
    };
    check();
    nav.addEventListener("scroll", check, { passive: true });
    const ro = new ResizeObserver(check);
    ro.observe(nav);
    for (const child of Array.from(nav.children)) ro.observe(child);
    return () => {
      nav.removeEventListener("scroll", check);
      ro.disconnect();
    };
  }, [categories.length, queues.length, projects.length]);

  const categoryMenu = (id: string) => (e: React.MouseEvent) => {
    const cat = useApp.getState().categories.find((x) => x.id === id);
    if (!cat) return;
    openMenuAt({ x: e.clientX, y: e.clientY }, [
      { label: t("Edit category…"), icon: "rename", onSelect: () => ui().openDialog({ kind: "category", category: cat }) },
      { label: openFolderLabel(), icon: "folder-open", disabled: !cat.saveDir, onSelect: () => cat.saveDir && void attempt(api.openPath(cat.saveDir)) },
      { separator: true },
      { label: t("Delete category"), icon: "delete", danger: true, disabled: cat.builtin, onSelect: () => void attempt(api.deleteCategory(cat.id), t("Could not delete the category")) },
    ]);
  };
  const queueMenu = (id: string) => (e: React.MouseEvent) => {
    const q = useApp.getState().queues.find((x) => x.id === id);
    if (!q) return;
    openMenuAt({ x: e.clientX, y: e.clientY }, [
      q.running
        ? { label: t("Stop queue"), icon: "stop-queue", onSelect: () => void attempt(api.stopQueue(q.id)) }
        : { label: t("Start queue"), icon: "start-queue", onSelect: () => void attempt(api.startQueue(q.id)) },
      { label: t("Edit schedule…"), icon: "scheduler", onSelect: () => ui().openSheet({ kind: "scheduler", queueId: q.id }) },
      { separator: true },
      { label: t("Delete queue"), icon: "delete", danger: true, disabled: q.builtin, onSelect: () => void attempt(api.deleteQueue(q.id), t("Could not delete the queue")) },
    ]);
  };

  return (
    <aside className="sidebar" aria-label={t("Library")}>
      <div className="brand" data-tauri-drag-region>
        <BrandTile size={36} />
        <span className="brand__name" data-tauri-drag-region>
          GRABO<span>NAUT</span>
        </span>
      </div>
      <nav className="nav" ref={navRef} data-more-below={moreBelow || undefined} data-more-above={moreAbove || undefined}>
        <Section title={t("Library")} />
        <NavItem view={{ kind: "all" }} icon="all" label={t("All downloads")} extra={<Count n={c.all} />} />
        <NavItem view={{ kind: "status", id: "unfinished" }} icon="unfinished" label={t("Unfinished")} extra={<Count n={c.unfinished} />} />
        <NavItem view={{ kind: "status", id: "finished" }} icon="finished" label={t("Finished")} extra={<Count n={c.finished} />} />

        {showCategories && <Section title={t("Categories")} onAdd={() => ui().openDialog({ kind: "category" })} addLabel={t("New category")} />}
        {showCategories && categories.map((cat) => (
          <NavItem
            key={cat.id}
            view={{ kind: "category", id: cat.id }}
            icon={categoryIcon(cat)}
            label={displayName(cat.name)}
            extra={<Count n={c.byCategory[cat.id] ?? 0} />}
            onContext={categoryMenu(cat.id)}
          />
        ))}

        <Section title={t("Queues")} onAdd={() => ui().openSheet({ kind: "scheduler", queueId: "new" })} addLabel={t("New queue")} />
        {queues.map((q) => (
          <NavItem
            key={q.id}
            view={{ kind: "queue", id: q.id }}
            icon={q.schedule.enabled && !q.running ? "status-scheduled" : "queue"}
            label={displayName(q.name)}
            onContext={queueMenu(q.id)}
            extra={
              q.running ? (
                <span className="q-live" data-tip={t("Running")}>
                  <span className="status-dot status-dot--live" />
                  {c.byQueue[q.id] ?? 0}
                </span>
              ) : q.schedule.enabled && q.schedule.startTime ? (
                <span className="q-time" data-tip={t("Next scheduled start")}>
                  {q.schedule.startTime}
                </span>
              ) : (
                <Count n={c.byQueue[q.id] ?? 0} />
              )
            }
          />
        ))}

        <Section title={t("Tools")} />
        <ToolItem icon="convert" label={t("Convert")} tab="convert" />
        <ToolItem icon="shrink" label={t("Make smaller")} tab="shrink" />
        <button type="button" className="side-item" title={t("Download a model from Hugging Face")} onClick={() => void attempt(api.openWindow("model"))}>
          <Icon name="model" size={16} />
          <span className="side-item__label">{t("AI models")}</span>
        </button>

        {(projects.length > 0) && <Section title={t("Grabber")} onAdd={() => ui().openSheet({ kind: "grabber", projectId: null })} addLabel={t("New grabber project")} />}
        {projects.map((p) => (
          <NavItem
            key={p.id}
            view={{ kind: "grabber", id: p.id }}
            icon="grabber-project"
            label={p.name}
            extra={<Count n={p.results.files?.length ?? 0} />}
            onContext={(e) =>
              openMenuAt({ x: e.clientX, y: e.clientY }, [
                { label: t("Open project…"), icon: "grabber", onSelect: () => ui().openSheet({ kind: "grabber", projectId: p.id }) },
                { separator: true },
                { label: t("Delete project"), icon: "delete", danger: true, onSelect: () => void attempt(api.deleteGrabberProject(p.id).then(() => api.grabberProjects()).then((g) => useApp.setState({ grabberProjects: g }))) },
              ])
            }
          />
        ))}
        <NavItem
          view={{ kind: "trash" }}
          icon="trash"
          label={t("Trash")}
          extra={<Count n={c.trash} />}
          onContext={(e) => openMenuAt({ x: e.clientX, y: e.clientY }, [{ label: t("Empty trash"), icon: "delete", danger: true, disabled: !c.trash, onSelect: () => void attempt(api.emptyTrash(), t("Could not empty the trash")) }])}
        />
      </nav>
      <SideFooter />
    </aside>
  );
}

function Section({ title, onAdd, addLabel }: { title: string; onAdd?: () => void; addLabel?: string }) {
  return (
    <div className="side-section">
      <span className="t-overline">{title}</span>
      {onAdd ? (
        <button type="button" className="side-section__add" aria-label={addLabel} data-tip={addLabel} onClick={onAdd}>
          <Icon name="plus" size={14} />
        </button>
      ) : (
        <span className="side-section__add" style={{ visibility: "hidden" }} aria-hidden="true" />
      )}
    </div>
  );
}

function SideFooter() {
  const dir = useApp(s => s.settings?.downloads.defaultDir);
  const theme = useApp(s => s.settings?.appearance.theme);
  const dark = theme === "dark" || (theme === "system" && document.documentElement.dataset.theme === "dark");
  const de = getLanguage() === "de";
  const [online, setOnline] = useState(false);
  useEffect(() => {
    const load = () => void api.integrationStatus().then(s => setOnline(!!s.extensionConnected), () => setOnline(false));
    load();
    const timer = window.setInterval(load, 25_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="dock">
      <button type="button" className="side-item" disabled={!dir} data-tip={dir} onClick={() => dir && void attempt(api.openPath(dir))}>
        <FolderOpen size={16}/>{t("Download folder")}
      </button>
      <button type="button" className="side-item" onClick={() => useUi.getState().openSheet({kind:"settings", section:"browser"})}>
        <Puzzle size={16}/>{de ? "Erweiterung" : "Extension"}<span className={"dock-dot" + (online ? " connected" : "")} data-tip={online ? t("Extension connected") : t("Extension not seen recently")}/>
      </button>
      <div className="dock-end">
        <button type="button" className="side-item" data-kbd="Ctrl ," onClick={() => useUi.getState().openSheet({kind:"settings"})}>
          <Settings2 size={16}/>{t("Settings")}
        </button>
        <button className="tb-btn" type="button" aria-label={t("Toggle theme")} data-tip={t("Toggle theme")}
          onClick={() => void patchSettings({appearance:{theme:dark ? "light":"dark"}})}>
          {dark ? <Sun size={16}/> : <Moon size={16}/>}
        </button>
      </div>
    </div>
  );
}
