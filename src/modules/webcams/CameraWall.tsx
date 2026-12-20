/**
 * Kamerawand mit den Layouts 1, 2, 4, 6, 9 und 16. Plätze lassen sich per Ziehen, Tastatur oder Menü belegen und tauschen,
 * die Ansicht lässt sich unter einem Namen speichern. Livevideo läuft nur in sichtbaren Plätzen und nur bis zum Limit.
 */
import './webcams.css';
import { useMemo, useRef, useState } from 'react';
import { CopyPlus, Eraser, Fullscreen, Maximize2, Minimize, MoreHorizontal, Pencil, Plus, Save, ScanEye, Star, Trash2, X } from 'lucide-react';
import { useT } from '@/core/i18n';
import { setSetting, useSetting } from '@/core/settings';
import { toast, toastError, type MenuItem } from '@/core/store';
import { HeaderSlot, usePanelFrame } from '@/shell/slots';
import { Button, confirmDialog, cx, Dialog, Field, Icon, IconButton, MenuButton, menuTrigger, Popover, SearchField, Segmented, Select, Spacer, TextInput, Tooltip, type Option } from '@/ui';
import { setCvActive, useAnalysis, useCvActive } from '@/modules/cv/analysis';
import { DetectionBar } from '@/modules/cv/DetectionBar';
import type { FrameElement } from '@/modules/cv/logic';
import { DetectionOverlay } from '@/modules/cv/Overlay';
import { useFullscreen } from '@/modules/tv/media';
import { CameraMedia, useLiveCount } from './CameraMedia';
import { sourceName, statusInfo, StatusDot } from './CamStatus';
import { Credit, hasCredit, LiveLink, sourceDisplay } from './Credit';
import { sortCameras } from './filters';
import { analysisPermission, mayAnalyse, useCameras, WALL_LAYOUTS, type CameraView, type WallLayout } from './logic';
import { cameraMenu } from './menu';
import { cityName, STATUS_COLOR } from './regions';
import { beginCameraDrag, openCamera, useCamDrag, useCameraFavorites, useSavedWalls, useWall, wall, WALL_GRID } from './state';
import { AudioMark } from './YoutubeControls';

const UNSAVED = '-';
const LIMITS = [1, 2, 4, 6, 9, 12, 16];
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss');

export function CameraWall({ variant }: { variant: 'panel' | 'view' }) {
  const t = useT();
  const { layout, slots, wallId } = useWall();
  const saved = useSavedWalls();
  const { cameras } = useCameras();
  const favorites = useCameraFavorites();
  const max = useSetting('cams.maxConcurrent');
  const over = useCamDrag((s) => s.drag?.over ?? null);
  const dragging = useCamDrag((s) => !!s.drag);
  const grid = useRef<HTMLDivElement>(null);
  const fs = useFullscreen(grid);
  const [naming, setNaming] = useState<null | 'new' | 'rename'>(null);
  const [busy, setBusy] = useState(false);

  const byId = useMemo(() => new Map(cameras.map((c) => [c.id, c])), [cameras]);
  const active = saved.list.find((w) => w.id === wallId);
  const filled = slots.filter(Boolean).length;
  const dirty = active ? active.layout !== layout || active.slots.join('|') !== slots.join('|') : filled > 0;
  const liveNow = useLiveCount();

  usePanelFrame({ count: filled });

  const run = async (what: string, job: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await job();
      if (done) toast('ok', done);
    } catch (e) {
      toastError(what, e);
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    if (!active) { setNaming('new'); return; }
    void run(t('Kameraansicht nicht gespeichert', 'Camera view not saved'), () => wall.save(active.name, active.id), t(`Gespeichert: ${active.name}`, `Saved: ${active.name}`));
  };
  const pickLayout = (v: string) => {
    const next = Number(v) as WallLayout;
    wall.setLayout(next);
    if (next === 16 && (navigator.hardwareConcurrency ?? 8) < 8) {
      toast('info', t(`16 Kameras brauchen viel Leistung; dieser Rechner hat ${navigator.hardwareConcurrency} Prozessorkerne. Es laufen höchstens ${max} Livebilder gleichzeitig.`, `16 cameras need a lot of power; this computer has ${navigator.hardwareConcurrency} processor cores. At most ${max} live pictures run at once.`));
    }
  };
  const remove = async () => {
    if (!active) return;
    const ok = await confirmDialog({ title: t('Kameraansicht löschen?', 'Delete camera view?'), text: t(`„${active.name}“ wird gelöscht. Die Belegung der Wand bleibt stehen.`, `“${active.name}” is deleted. The wall keeps its current cameras.`), confirm: t('Löschen', 'Delete'), danger: true });
    if (ok) void run(t('Kameraansicht nicht gelöscht', 'Camera view not deleted'), () => wall.remove(active.id), t(`Gelöscht: ${active.name}`, `Deleted: ${active.name}`));
  };
  const clearAll = async () => {
    if (!filled) return;
    const ok = await confirmDialog({ title: t('Alle Plätze leeren?', 'Clear all slots?'), text: t('Die Kameras verschwinden aus der Wand. Gespeicherte Ansichten bleiben unverändert, bis erneut gespeichert wird.', 'The cameras leave the wall. Saved views stay unchanged until saved again.'), confirm: t('Leeren', 'Clear') });
    if (ok) wall.clearAll();
  };

  const wallOptions: Option[] = [
    { value: UNSAVED, label: t('Nicht gespeicherte Ansicht', 'Unsaved view') },
    ...saved.list.map((w) => ({ value: w.id, label: w.name, description: t(`${w.layout} Plätze, ${w.slots.filter(Boolean).length} belegt`, `${w.layout} slots, ${w.slots.filter(Boolean).length} used`) })),
  ];
  const moreItems = (): MenuItem[] => [
    { label: t('Speichern unter …', 'Save as …'), icon: CopyPlus, run: () => setNaming('new') },
    { label: t('Umbenennen …', 'Rename …'), icon: Pencil, disabled: !active, run: () => setNaming('rename') },
    { label: t('Gespeicherte Ansicht löschen', 'Delete saved view'), icon: Trash2, danger: true, disabled: !active, run: () => void remove() },
    { separator: true },
    { label: t('Alle Plätze leeren', 'Clear all slots'), icon: Eraser, disabled: !filled, run: () => void clearAll() },
    { separator: true },
    {
      label: t(`Livebilder gleichzeitig: höchstens ${max}`, `Live pictures at once: at most ${max}`),
      items: LIMITS.map((n) => ({ label: String(n), checked: n === max, run: () => setSetting('cams.maxConcurrent', n) })),
    },
  ];

  const picker = (
    <Select
      className="cam-wall-select" size="sm" label={t('Gespeicherte Kameraansicht', 'Saved camera view')} value={active ? active.id : UNSAVED} options={wallOptions}
      onChange={(v) => { const w = saved.list.find((x) => x.id === v); if (w) wall.load(w); else wall.detach(); }}
    />
  );
  const saveButton = (
    <Button size="sm" icon={Save} loading={busy} onClick={save} tooltip={active ? t(`„${active.name}“ mit dem aktuellen Stand überschreiben`, `Overwrite “${active.name}” with the current state`) : t('Aktuelle Belegung unter einem Namen speichern', 'Save the current arrangement under a name')} data-cam="wall-save">
      {t('Speichern', 'Save')}{dirty && <span className="cam-dirty" aria-label={t('ungespeicherte Änderungen', 'unsaved changes')} role="img" />}
    </Button>
  );
  const layoutSwitch = (
    <Segmented
      size="sm" label={t('Anzahl der Kameras', 'Number of cameras')} value={String(layout)} onChange={pickLayout}
      options={WALL_LAYOUTS.map((n) => ({ value: String(n), label: String(n), title: n === 16 ? t('16 Kameras, bei ausreichender Leistung', '16 cameras, given sufficient power') : t(`${n} ${n === 1 ? 'Kamera' : 'Kameras'}`, `${n} ${n === 1 ? 'camera' : 'cameras'}`) }))}
    />
  );
  const tools = (
    <>
      <MenuButton iconOnly icon={MoreHorizontal} label={t('Weitere Aktionen', 'More actions')} placement="bottom-end" items={moreItems} />
      <IconButton icon={Fullscreen} label={t('Kamerawand im Vollbild', 'Camera wall fullscreen')} disabled={!fs.supported} onClick={fs.toggle} />
    </>
  );
  const summary = (
    <span className="cam-wall-sum" data-cam="wall-summary">
      {t(`${filled}/${layout} belegt`, `${filled}/${layout} used`)}
      {liveNow.running + liveNow.waiting > 0 && <> · {liveNow.waiting ? t(`${liveNow.running} live, ${liveNow.waiting} warten (Limit ${max})`, `${liveNow.running} live, ${liveNow.waiting} waiting (limit ${max})`) : t(`${liveNow.running} live`, `${liveNow.running} live`)}</>}
      {saved.error && <Tooltip content={saved.error}><span className="cam-wall-err" tabIndex={0}> · {t('Gespeicherte Ansichten nicht lesbar', 'Saved views unreadable')}</span></Tooltip>}
    </span>
  );
  const { cols, rows } = WALL_GRID[layout];

  return (
    <div className={cx('cam-wall', `is-${variant}`)} data-cam-wall={layout}>
      {variant === 'panel' ? (
        <>
          <HeaderSlot>{picker}{saveButton}{tools}</HeaderSlot>
          <div className="cam-wall-bar">{layoutSwitch}<Spacer />{summary}</div>
        </>
      ) : (
        <div className="cam-wall-bar is-view" role="toolbar" aria-label={t('Kamerawand', 'Camera wall')}>
          <h2>{t('Kamerawand', 'Camera wall')}</h2>
          {layoutSwitch}
          {summary}
          <Spacer />
          {picker}{saveButton}{tools}
        </div>
      )}
      <div ref={grid} className={cx('cam-wall-grid', dragging && 'is-dragging')} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
        {slots.map((id, i) => (
          <WallCell
            key={id ?? `empty-${i}`} index={i} id={id} camera={id ? byId.get(id) : undefined} over={over === i} cols={cols} count={slots.length}
            favorite={!!id && favorites.has(id)} cameras={cameras} favorites={favorites} used={slots}
          />
        ))}
        {fs.active && <IconButton className="cam-wall-exit" variant="solid" icon={Minimize} label={t('Vollbild verlassen', 'Leave fullscreen')} onClick={fs.toggle} />}
      </div>
      {naming && (
        <NameDialog
          title={naming === 'rename' ? t('Kameraansicht umbenennen', 'Rename camera view') : t('Kameraansicht speichern', 'Save camera view')}
          initial={naming === 'rename' && active ? active.name : ''} taken={saved.list.filter((w) => !(naming === 'rename' && w.id === active?.id)).map((w) => w.name)}
          onClose={() => setNaming(null)}
          onSubmit={(name) => {
            const id = naming === 'rename' ? active?.id : undefined;
            setNaming(null);
            void run(t('Kameraansicht nicht gespeichert', 'Camera view not saved'), () => wall.save(name, id), t(`Gespeichert: ${name}`, `Saved: ${name}`));
          }}
        />
      )}
    </div>
  );
}

/* ── Platz der Wand ───────────────────────────────────────────────────── */
interface CellProps {
  index: number; id: string | null; camera?: CameraView; over: boolean; cols: number; count: number; favorite: boolean;
  cameras: CameraView[]; favorites: ReadonlySet<string>; used: (string | null)[];
}

function WallCell({ index, id, camera, over, cols, count, favorite, cameras, favorites, used }: CellProps) {
  const t = useT();
  const add = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  const [frame, setFrame] = useState<FrameElement | null>(null);
  useSetting('cv.enabled');
  useSetting('cv.analysisGrants'); // eigene Erlaubnis wirkt sofort
  const allowed = !!camera && mayAnalyse(camera);
  const permission = camera ? analysisPermission(camera) : null;
  const cvOn = useCvActive((s) => !!id && !!s.ids[id]) && allowed;
  const analysis = useAnalysis(camera && allowed ? { id: camera.id, analysisAllowed: camera.analysisAllowed } : null, frame, cvOn);

  const focusSlot = (n: number) => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-wall-slot="${n}"]`)?.focus());
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' ? -cols : e.key === 'ArrowDown' ? cols : 0;
    const to = index + step;
    if (step && to >= 0 && to < count) {
      e.preventDefault();
      e.stopPropagation();
      // Alt tauscht die Plätze, sonst wandert nur der Fokus
      if (e.altKey && id) wall.swap(index, to);
      focusSlot(to);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && id) { e.preventDefault(); e.stopPropagation(); wall.clear(index); focusSlot(index); }
    else if (e.key === 'Enter' && id) { e.preventDefault(); openCamera(id); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPicking(true); }
  };

  if (!id) {
    return (
      <div className={cx('cam-cell is-empty', over && 'is-over')} data-wall-slot={index} tabIndex={0} onKeyDown={onKeyDown} aria-label={t(`Platz ${index + 1}, leer. Eingabetaste wählt eine Kamera.`, `Slot ${index + 1}, empty. Enter picks a camera.`)}>
        <button ref={add} type="button" className="cam-cell-add" tabIndex={-1} onClick={() => setPicking(true)}>
          <Icon icon={Plus} size="lg" />
          <span>{t('Kamera wählen', 'Pick a camera')}</span>
          <small>{t('oder hierher ziehen', 'or drag one here')}</small>
        </button>
        <span className="cam-cell-no">{index + 1}</span>
        {picking && <CameraPicker anchor={() => add.current} cameras={cameras} favorites={favorites} used={used} onClose={() => setPicking(false)} onPick={(camId) => { wall.place(index, camId); setPicking(false); focusSlot(index); }} />}
      </div>
    );
  }
  if (!camera) {
    return (
      <div className={cx('cam-cell is-missing', over && 'is-over')} data-wall-slot={index} tabIndex={0} onKeyDown={onKeyDown}>
        <div className="cam-cell-add">
          <span>{t('Kamera nicht geladen', 'Camera not loaded')}</span>
          <small className="ui-mono">{id}</small>
          <Button size="sm" icon={X} onClick={() => wall.clear(index)}>{t('Platz leeren', 'Clear slot')}</Button>
        </div>
      </div>
    );
  }

  const info = statusInfo(t, camera);
  const status = info.label;
  const menu = (): MenuItem[] => [
    ...cameraMenu(camera, favorite),
    { separator: true },
    ...(allowed ? [{ label: cvOn ? t('Objekterkennung beenden', 'Stop object detection') : t('Objekterkennung starten (lokal)', 'Start object detection (local)'), icon: ScanEye, checked: cvOn, run: () => setCvActive(camera.id, !cvOn) }] : []),
    { label: t('Platz leeren', 'Clear slot'), icon: X, run: () => wall.clear(index) },
  ];
  return (
    <div
      className={cx('cam-cell', over && 'is-over')} data-wall-slot={index} data-cam={camera.id} tabIndex={0} onKeyDown={onKeyDown}
      aria-label={t(`Platz ${index + 1}: ${camera.name}, ${status}. Alt und Pfeiltasten tauschen Plätze, Entf leert den Platz.`, `Slot ${index + 1}: ${camera.name}, ${status}. Alt and arrow keys swap slots, Delete clears the slot.`)}
      {...menuTrigger(menu)}
    >
      <CameraMedia
        camera={camera} size="cell" onFrame={setFrame} overlay={<DetectionOverlay element={frame} analysis={analysis} />}
        strip={analysis.on && permission ? <DetectionBar analysis={analysis} basis={permission.basis} frame={permission.frame} element={frame} license={camera.license} source={sourceName(camera.sourceId)} /> : null}
      />
      {hasCredit(camera.display) && <div className="cam-cell-credit"><Credit display={sourceDisplay(camera)} /><LiveLink camera={camera} compact /></div>}
      <div className="cam-cell-bar" onPointerDown={(e) => beginCameraDrag(e, camera.id, camera.name, index)}>
        <Tooltip content={`${status}: ${info.tip}`}><StatusDot info={info} /></Tooltip>
        <span className="cam-cell-name ui-truncate">{camera.name}</span>
        {camera.city && !camera.name.toLowerCase().includes(cityName(camera.city).toLowerCase()) && <span className="cam-cell-city ui-truncate">{cityName(camera.city)}</span>}
        <AudioMark camera={camera} />
        {favorite && <Icon icon={Star} size="sm" className="cam-tile-fav is-inline" />}
        <Spacer />
        {allowed && <IconButton size="sm" icon={ScanEye} active={cvOn} label={cvOn ? t('Objekterkennung beenden', 'Stop object detection') : t('Objekterkennung starten (lokal)', 'Start object detection (local)')} onClick={() => setCvActive(camera.id, !cvOn)} />}
        <IconButton size="sm" icon={Maximize2} label={t('Kamera öffnen', 'Open camera')} onClick={() => openCamera(camera.id)} />
        <IconButton size="sm" icon={X} label={t('Platz leeren', 'Clear slot')} onClick={() => wall.clear(index)} />
      </div>
    </div>
  );
}

/* ── Kamera für einen Platz wählen ────────────────────────────────────── */
function CameraPicker({ anchor, cameras, favorites, used, onPick, onClose }: {
  anchor: () => Element | null; cameras: CameraView[]; favorites: ReadonlySet<string>; used: (string | null)[]; onPick: (id: string) => void; onClose: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const hits = useMemo(() => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const list = cameras.filter((c) => c.kind !== 'external' && !used.includes(c.id) && words.every((w) => fold(`${c.name} ${c.city ?? ''} ${c.operator} ${c.country ?? ''}`).includes(w)));
    return { total: list.length, list: sortCameras(list, favorites).slice(0, 60) };
  }, [cameras, favorites, used, query]);
  const move = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('.cam-pick-row')];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    (rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))] ?? rows[0])?.focus();
  };
  return (
    <Popover anchor={anchor} onClose={onClose} placement="bottom" label={t('Kamera wählen', 'Pick a camera')} className="cam-pick">
      <div onKeyDown={move}>
        <SearchField autoFocus label={t('Kamera, Stadt oder Betreiber', 'Camera, city or operator')} value={query} onChange={setQuery} onSubmit={() => { if (hits.list[0]) onPick(hits.list[0].id); }} />
        <div className="cam-pick-list" role="listbox" aria-label={t('Kameras', 'Cameras')}>
          {hits.list.map((c) => (
            <button key={c.id} type="button" role="option" aria-selected={false} className="cam-pick-row" onClick={() => onPick(c.id)}>
              <i className="cam-dot" style={{ background: STATUS_COLOR[c.status] }} />
              <span className="ui-truncate">{c.name}</span>
              <span className="cam-pick-city ui-truncate">{[cityName(c.city), c.country].filter(Boolean).join(' · ')}</span>
            </button>
          ))}
          {!hits.list.length && <p className="cam-pick-none">{t('Keine passende Kamera. Kameras, die nur extern laufen oder schon in der Wand liegen, fehlen hier.', 'No matching camera. Cameras that are external only or already on the wall are not listed.')}</p>}
        </div>
        {hits.total > hits.list.length && <p className="cam-pick-more">{t(`${hits.list.length} von ${hits.total}. Suche eingrenzen, um weitere zu sehen.`, `${hits.list.length} of ${hits.total}. Narrow the search to see more.`)}</p>}
      </div>
    </Popover>
  );
}

/* ── Name einer gespeicherten Ansicht ─────────────────────────────────── */
function NameDialog({ title, initial, taken, onSubmit, onClose }: { title: string; initial: string; taken: string[]; onSubmit: (name: string) => void; onClose: () => void }) {
  const t = useT();
  const [name, setName] = useState(initial);
  const clean = name.trim();
  const clash = taken.some((n) => n.toLowerCase() === clean.toLowerCase());
  const submit = () => { if (clean && !clash) onSubmit(clean); };
  return (
    <Dialog
      title={title} size="sm" onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" disabled={!clean || clash} onClick={submit}>{t('Speichern', 'Save')}</Button></>}
    >
      <Field label={t('Name', 'Name')} required error={clash ? t('Diesen Namen gibt es schon.', 'This name already exists.') : undefined}>
        {(p) => <TextInput {...p} value={name} onChange={setName} maxLength={60} data-autofocus="" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }} />}
      </Field>
    </Dialog>
  );
}
