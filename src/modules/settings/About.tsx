/**
 * Info (Anforderung 03.3): Logo, Name, Version, Kennzeichnung der unabhängigen, privaten Entwicklung, Pflichtangaben aller
 * Daten und Lizenzen der Drittsoftware. Die Pflichtangaben der Quellen kommen aus dem Register, damit nichts fehlt, was
 * eingebaut ist, und nichts genannt wird, was es nicht gibt.
 */
import { useMemo, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { Icon, SearchField, Section } from '@/ui';
import { CATEGORY_LABEL, CATEGORY_ORDER } from '@/modules/datasources/logic';
import { BASEMAP_PROVIDERS } from '@/modules/map/logic';
import { APP_NAME, LOGO_URL } from '@/shell/brand';
import { systemInfo, useLoad } from './data';
import { ASSET_LICENSES, BUNDLED_DATA, CORE_LICENSES, UI_LICENSES, type LicenseEntry } from './licenses';

interface Attribution { key: string; name: string; bi?: { de: string; en: string }; text: string; license: string; url: string | null; category: string }

/** Pflichtangaben aller nutzbaren Quellen, gleiche Angabe einmal; dazu Ebenen mit eigener Angabe */
function attributions(): Attribution[] {
  const seen = new Set<string>();
  const out: Attribution[] = [];
  for (const d of registry.sources.values()) {
    if (d.access === 'unavailable') continue;
    const text = d.attribution?.trim() || d.publisher;
    const key = `${text}|${d.license}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key: d.id, name: d.name, text, license: d.license, url: d.termsUrl ?? d.homepage ?? null, category: d.category });
  }
  for (const l of registry.layers.values()) {
    const text = l.attribution?.trim();
    if (!text || [...seen].some((k) => k.startsWith(`${text}|`))) continue;
    seen.add(`${text}|`);
    out.push({ key: `layer:${l.id}`, name: l.de, bi: { de: l.de, en: l.en }, text, license: '', url: null, category: 'layers' });
  }
  return out;
}

const Link = ({ url, children }: { url: string | null; children: React.ReactNode }) => (url
  ? <button type="button" className="ui-link" onClick={() => void openExternal(url)}>{children}<Icon icon={ExternalLink} size="sm" /></button>
  : <>{children}</>);

function LicenseList({ items }: { items: readonly LicenseEntry[] }) {
  return (
    <ul className="set-attr">
      {items.map((e) => <li key={e.name}><b><Link url={e.url}>{e.name}</Link><small>{e.version}</small></b><span>{e.license}</span></li>)}
    </ul>
  );
}

export function AboutContent({ compact }: { compact?: boolean }) {
  const t = useT();
  const info = useLoad(systemInfo);
  const [query, setQuery] = useState('');
  const all = useMemo(attributions, []);
  const q = query.trim().toLowerCase();
  const shown = q ? all.filter((a) => `${a.name} ${a.text} ${a.license}`.toLowerCase().includes(q)) : all;
  const groups = [...CATEGORY_ORDER, 'layers'].map((c) => ({ c, items: shown.filter((a) => a.category === c) })).filter((g) => g.items.length);
  const basemaps = Object.values(BASEMAP_PROVIDERS);
  const software = UI_LICENSES.length + ASSET_LICENSES.length + CORE_LICENSES.length;
  const version = info.data?.appVersion ?? (info.error ? t('nicht lesbar', 'not readable') : '…');

  return (
    <div className="set-about">
      <div className="set-about-brand">
        <img src={LOGO_URL} alt="" draggable={false} />
        <div>
          <h2>Palantir <b>GOTHAM</b><span className="ui-sr">{APP_NAME}</span></h2>
          <p>{t('Version', 'Version')} {version}{info.data ? ` · ${info.data.runtime === 'tauri' ? t('Desktop-App', 'desktop app') : t('Entwicklungsbrücke', 'development bridge')} · ${t('Schema', 'schema')} ${info.data.schemaVersion}` : ''}</p>
          <p>{t('Lokale Plattform für Recherche, Lagebild und Analyse mit offenen Daten', 'Local platform for research, situational awareness and analysis with open data')}</p>
        </div>
      </div>

      <p className="set-about-notice" role="note">
        <strong>{t('Unabhängige, private Entwicklung.', 'Independent, private development.')}</strong>{' '}
        {t('Diese Anwendung ist nicht mit Palantir Technologies Inc. verbunden, wird von ihr weder unterstützt noch geprüft und ist kein Produkt dieses Unternehmens. „Palantir“ und „Gotham“ werden hier nur als Name eines privaten Projekts verwendet; Marken gehören ihren Inhabern.', 'This application is not affiliated with Palantir Technologies Inc., is neither endorsed nor reviewed by it and is not a product of that company. “Palantir” and “Gotham” are used here only as the name of a private project; trademarks belong to their owners.')}
      </p>

      <Section title={t('Pflichtangaben: mitgelieferte Daten und Kartenanbieter', 'Attributions: bundled data and map providers')} count={BUNDLED_DATA.length + basemaps.length} defaultOpen>
        <ul className="set-attr">
          {BUNDLED_DATA.map((d) => <li key={d.name}><b><Link url={d.url}>{d.name}</Link><small>{d.license}</small></b><span>{d.attribution}</span></li>)}
          {basemaps.map((p) => <li key={p.id}><b>{p.name}<small>{p.license}</small></b><span>{p.attribution}</span></li>)}
        </ul>
      </Section>

      <Section title={t('Pflichtangaben der Datenquellen', 'Attributions of the data sources')} count={all.length} defaultOpen={!compact}>
        <div className="set-pad"><SearchField value={query} onChange={setQuery} label={t('Pflichtangaben durchsuchen', 'Search attributions')} /></div>
        {!groups.length && <p className="set-pad set-note">{t('Keine Angabe passt zur Suche.', 'No attribution matches the search.')}</p>}
        {groups.map((g) => (
          <div key={g.c}>
            <p className="set-attr-head">{g.c === 'layers' ? t('Kartenebenen mit eigener Angabe', 'Map layers with own attribution') : t.bi(CATEGORY_LABEL[g.c as keyof typeof CATEGORY_LABEL])}</p>
            <ul className="set-attr">
              {g.items.map((a) => <li key={a.key}><b><Link url={a.url}>{a.bi ? t.bi(a.bi) : a.name}</Link>{a.license && <small>{a.license}</small>}</b><span>{a.text}</span></li>)}
            </ul>
          </div>
        ))}
        <p className="set-pad set-note">{t('Nicht nutzbare Quellen fehlen hier, weil die App von ihnen nichts abruft. Inhalte der Nachrichtenfeeds gehören ihren Herausgebern; die App zeigt Überschrift, Anriss und Link zum Original.', 'Unusable sources are missing here because the app fetches nothing from them. Content of the news feeds belongs to its publishers; the app shows headline, teaser and a link to the original.')}</p>
      </Section>

      <Section title={t('Lizenzen der Drittsoftware', 'Third-party software licences')} count={software} defaultOpen={!compact}>
        <p className="set-attr-head">{t('Oberfläche', 'Interface')}</p>
        <LicenseList items={UI_LICENSES} />
        <p className="set-attr-head">{t('Schriften und Modelle', 'Fonts and models')}</p>
        <LicenseList items={ASSET_LICENSES} />
        <p className="set-attr-head">{t('Desktop-Hülle und lokaler Kern', 'Desktop shell and local core')}</p>
        <LicenseList items={CORE_LICENSES} />
      </Section>
    </div>
  );
}
