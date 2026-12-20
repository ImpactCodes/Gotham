/**
 * SETTINGS (Anforderung 36): links die 20 Bereiche mit Suche, rechts der gewählte Bereich. Jede Zeile ist an einen echten
 * Schlüssel gebunden; was noch fehlt, nennt der Bereich mit Grund.
 */
import './settings.css';
import { useEffect, useRef, type ComponentType } from 'react';
import { useT } from '@/core/i18n';
import { Icon, SearchField } from '@/ui';
import { Boundary } from '@/shell/Boundary';
import { matchSections, sectionDef } from './sections';
import { currentSection, selectSection, useSettingsUi, type SectionId } from './state';
import AboutSection from './sections/AboutSection';
import AiSection from './sections/AiSection';
import AppearanceSection from './sections/AppearanceSection';
import AviationSection from './sections/AviationSection';
import BackupSection from './sections/BackupSection';
import CamerasSection from './sections/CamerasSection';
import DatabaseSection from './sections/DatabaseSection';
import DiagnosticsSection from './sections/DiagnosticsSection';
import GeneralSection from './sections/GeneralSection';
import LanguageSection from './sections/LanguageSection';
import MapSection from './sections/MapSection';
import MaritimeSection from './sections/MaritimeSection';
import NotificationsSection from './sections/NotificationsSection';
import PerformanceSection from './sections/PerformanceSection';
import PrivacySection from './sections/PrivacySection';
import ShortcutsSection from './sections/ShortcutsSection';
import SourcesSection from './sections/SourcesSection';
import TvSection from './sections/TvSection';
import UsageSection from './sections/UsageSection';
import WorkspaceSection from './sections/WorkspaceSection';

const BODY: Record<SectionId, ComponentType> = {
  general: GeneralSection, appearance: AppearanceSection, language: LanguageSection, workspace: WorkspaceSection, map: MapSection,
  sources: SourcesSection, cameras: CamerasSection, tv: TvSection, aviation: AviationSection, maritime: MaritimeSection, ai: AiSection,
  usage: UsageSection, notifications: NotificationsSection, database: DatabaseSection, privacy: PrivacySection, shortcuts: ShortcutsSection,
  performance: PerformanceSection, backup: BackupSection, diagnostics: DiagnosticsSection, about: AboutSection,
};

export default function SettingsView() {
  const t = useT();
  const query = useSettingsUi((s) => s.query);
  const section = useSettingsUi(currentSection);
  const jump = useSettingsUi((s) => s.jump);
  const list = matchSections(query);
  const body = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLDivElement>(null);
  useEffect(() => { body.current?.scrollTo({ top: 0 }); }, [section, jump]);

  const def = sectionDef(section);
  const Body = BODY[section];
  const focusTab = (id: SectionId) => requestAnimationFrame(() => nav.current?.querySelector<HTMLElement>(`[data-section="${id}"]`)?.focus());

  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    const next = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : null;
    if (next === null || !list.length) return;
    e.preventDefault();
    const target = list[(next + list.length) % list.length];
    selectSection(target.id);
    focusTab(target.id);
  };

  return (
    <div className="set-view">
      <nav className="set-nav" aria-label={t('Bereiche der Einstellungen', 'Settings sections')}>
        <div className="set-nav-search">
          <SearchField
            value={query} onChange={(v) => useSettingsUi.setState({ query: v })} label={t('Einstellungen durchsuchen', 'Search settings')}
            onSubmit={() => { if (list[0]) { selectSection(list[0].id); focusTab(list[0].id); } }}
            onKeyDown={(e) => { if (e.key === 'ArrowDown' && list[0]) { e.preventDefault(); focusTab(list.find((s) => s.id === section)?.id ?? list[0].id); } }}
          />
        </div>
        <div ref={nav} className="set-nav-list" role="tablist" aria-orientation="vertical" aria-label={t('Bereiche', 'Sections')}>
          {list.map((s, i) => (
            <button
              key={s.id} type="button" role="tab" id={`set-tab-${s.id}`} data-section={s.id} aria-selected={s.id === section} aria-controls="set-panel"
              tabIndex={s.id === section || (i === 0 && !list.some((x) => x.id === section)) ? 0 : -1}
              className="set-nav-item" onClick={() => selectSection(s.id)} onKeyDown={(e) => onKeyDown(e, i)}
            >
              <Icon icon={s.icon} />
              <span>{t(s.de, s.en)}</span>
            </button>
          ))}
          {!list.length && <p className="set-nav-empty">{t('Kein Bereich passt zur Suche.', 'No section matches the search.')}</p>}
        </div>
        <p className="set-nav-foot">{t(`${list.length} von 20 Bereichen`, `${list.length} of 20 sections`)}</p>
      </nav>
      <section className="set-main" role="tabpanel" id="set-panel" aria-labelledby={`set-tab-${section}`}>
        <header className="set-head">
          <Icon icon={def.icon} size="lg" />
          <div>
            <h2>{t(def.de, def.en)}{t.locale === 'de-DE' && <small>{def.name}</small>}</h2>
            <p>{t.bi(def.about)}</p>
          </div>
        </header>
        <div ref={body} className="set-body">
          <div className="set-content">
            <Boundary key={section} name={t(def.de, def.en)}><Body /></Boundary>
          </div>
        </div>
      </section>
    </div>
  );
}
