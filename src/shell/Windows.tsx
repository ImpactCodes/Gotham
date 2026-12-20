/** Schwebende Fenster aus `useWindows`; Inhalt und Maße kommen aus der Fenster-Registry (`WindowDef`). */
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { useWindows } from '@/core/store';
import { FloatingWindow, WindowLayer } from '@/ui';
import { Boundary } from './Boundary';

export function Windows() {
  const t = useT();
  const list = useWindows((s) => s.list);
  const { update, focus, close } = useWindows.getState();
  // Fenster, deren Modul in diesem Build fehlt, bleiben gespeichert, werden aber nicht gezeichnet
  const known = list.filter((w) => registry.windows.has(w.kind));
  if (!known.length) return null;
  return (
    <WindowLayer>
      {known.map((w) => {
        const def = registry.windows.get(w.kind)!;
        let title = w.title;
        if (!title) { try { title = def.title?.(w.props); } catch (e) { console.error(`Fenstertitel ${w.kind}`, e); } }
        title ||= t('Fenster', 'Window');
        return (
          <FloatingWindow
            key={w.id} title={title} icon={def.icon} tone={def.tone} z={w.z}
            rect={{ x: w.x, y: w.y, w: w.w ?? def.width, h: w.h ?? def.height }}
            onRect={(r) => update(w.id, { x: r.x, y: r.y, w: r.w, h: r.h })}
            onFocus={() => { if (useWindows.getState().list.some((o) => o.z > w.z)) focus(w.id); }}
            onClose={() => close(w.id)}
          >
            <Boundary name={title}><def.Component windowId={w.id} props={w.props} /></Boundary>
          </FloatingWindow>
        );
      })}
    </WindowLayer>
  );
}
