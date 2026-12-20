/** Filterleiste: Objekttypen (mit Farbe), Beziehungstypen, Status, Zeitraum der Gültigkeit, isolierte Knoten, Abfrageumfang. */
import { FilterX } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { Button, Checkbox, Segmented, Select, Switch } from '@/ui';
import type { GraphFilter, RelationStatus } from './logic';
import { typeName, typeToken } from './actions';
import { useGraphUi } from './state';

interface Facets { entityTypes: Record<string, number>; relTypes: Record<string, number>; statuses: Record<RelationStatus, number> }

const toggle = (list: string[] | undefined, all: string[], value: string, on: boolean): string[] | undefined => {
  const current = new Set(list ?? all);
  if (on) current.add(value); else current.delete(value);
  return current.size === all.length && all.every((v) => current.has(v)) ? undefined : [...current];
};

const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const parseDay = (v: string, end: boolean): number | null => {
  if (!v) return null;
  const t = new Date(`${v}T${end ? '23:59:59' : '00:00:00'}`).getTime();
  return Number.isFinite(t) ? t : null;
};

export function Filters({ facets, undated }: { facets: Facets; undated: number }) {
  const t = useT();
  const filter = useGraphUi((s) => s.filter);
  const limit = useGraphUi((s) => s.limit);
  const includeProposed = useGraphUi((s) => s.includeProposed);
  const set = (patch: Partial<GraphFilter>) => useGraphUi.setState((s) => ({ filter: { ...s.filter, ...patch } }));
  const types = Object.keys(facets.entityTypes).sort((a, b) => facets.entityTypes[b] - facets.entityTypes[a]);
  const rels = Object.keys(facets.relTypes).sort((a, b) => facets.relTypes[b] - facets.relTypes[a]);
  const statuses: RelationStatus[] = ['confirmed', 'proposed'];
  const active = Number(!!filter.entityTypes) + Number(!!filter.relTypes) + Number(!!filter.statuses) + Number(!!filter.period) + Number(!!filter.hideIsolated);
  const period = filter.period;
  return (
    <aside className="gr-filters" aria-label={t('Filter', 'Filter')}>
      <header className="gr-f-head">
        <span className="ui-caps">{t('Filter', 'Filter')}</span>
        <span className="ui-spacer" />
        {active > 0 && <Button size="sm" variant="ghost" icon={FilterX} onClick={() => useGraphUi.setState({ filter: {} })}>{t(`${active} zurücksetzen`, `reset ${active}`)}</Button>}
      </header>
      <section className="gr-f-sec">
        <h4 className="ui-caps">{t('Objekttypen', 'Object types')}</h4>
        {!types.length && <p className="gr-none">–</p>}
        {types.map((type) => (
          <div key={type} className="gr-f-row">
            <i className="gr-swatch" style={{ background: `var(${typeToken(type)})` }} aria-hidden />
            <Checkbox checked={!filter.entityTypes || filter.entityTypes.includes(type)} onChange={(on) => set({ entityTypes: toggle(filter.entityTypes, types, type, on) })} label={typeName(type)} />
            <span className="gr-f-count ui-mono">{fmtNum(facets.entityTypes[type])}</span>
          </div>
        ))}
      </section>
      <section className="gr-f-sec">
        <h4 className="ui-caps">{t('Beziehungstypen', 'Relationship types')}</h4>
        {!rels.length && <p className="gr-none">–</p>}
        {rels.map((rel) => (
          <div key={rel} className="gr-f-row">
            <Checkbox checked={!filter.relTypes || filter.relTypes.includes(rel)} onChange={(on) => set({ relTypes: toggle(filter.relTypes, rels, rel, on) })} label={rel || t('ohne Art', 'no type')} />
            <span className="gr-f-count ui-mono">{fmtNum(facets.relTypes[rel])}</span>
          </div>
        ))}
      </section>
      <section className="gr-f-sec">
        <h4 className="ui-caps">{t('Status', 'Status')}</h4>
        {statuses.map((s) => (
          <div key={s} className="gr-f-row">
            <i className={`gr-line is-${s}`} aria-hidden />
            <Checkbox checked={!filter.statuses || filter.statuses.includes(s)} onChange={(on) => set({ statuses: toggle(filter.statuses, statuses, s, on) as RelationStatus[] | undefined })} label={s === 'confirmed' ? t('Bestätigt', 'Confirmed') : t('Vorgeschlagen', 'Proposed')} />
            <span className="gr-f-count ui-mono">{fmtNum(facets.statuses[s])}</span>
          </div>
        ))}
      </section>
      <section className="gr-f-sec">
        <h4 className="ui-caps">{t('Zeitraum der Gültigkeit', 'Validity period')}</h4>
        <div className="gr-f-dates">
          <label><span>{t('von', 'from')}</span><input className="ui-input is-mono" type="date" value={period ? day(period.from) : ''} onChange={(e) => { const from = parseDay(e.target.value, false); set({ period: from == null ? (period && period.to < 8.64e15 ? { from: -8.64e15, to: period.to } : undefined) : { from, to: period?.to ?? 8.64e15 } }); }} /></label>
          <label><span>{t('bis', 'to')}</span><input className="ui-input is-mono" type="date" value={period && period.to < 8.64e15 ? day(period.to) : ''} onChange={(e) => { const to = parseDay(e.target.value, true); set({ period: to == null ? (period && period.from > -8.64e15 ? { from: period.from, to: 8.64e15 } : undefined) : { from: period?.from ?? -8.64e15, to } }); }} /></label>
        </div>
        <Segmented
          size="sm" label={t('Beziehungen ohne Zeitangabe', 'Relationships without dates')} value={filter.undated ?? 'keep'} onChange={(v) => set({ undated: v })}
          options={[{ value: 'keep', label: t('ohne Datum zeigen', 'show undated') }, { value: 'drop', label: t('ausblenden', 'hide') }]}
        />
        {period && <p className="gr-hint">{t(`${fmtNum(undated)} sichtbare Beziehungen haben keine Zeitangabe; über sie sagt der Zeitfilter nichts.`, `${fmtNum(undated)} visible relationships have no dates; the time filter says nothing about them.`)}</p>}
      </section>
      <section className="gr-f-sec">
        <Switch checked={!!filter.hideIsolated} onChange={(on) => set({ hideIsolated: on || undefined })} label={t('Objekte ohne sichtbare Beziehung ausblenden', 'Hide objects without visible relationship')} />
      </section>
      <section className="gr-f-sec">
        <h4 className="ui-caps">{t('Abfragen', 'Queries')}</h4>
        <Select size="sm" label={t('Höchstzahl Objekte je Abfrage', 'Max objects per query')} value={String(limit)} onChange={(v) => useGraphUi.setState({ limit: Number(v) })} options={[100, 300, 1000, 2000, 5000].map((n) => ({ value: String(n), label: t(`höchstens ${fmtNum(n)} Objekte`, `at most ${fmtNum(n)} objects`) }))} />
        <Switch checked={includeProposed} onChange={(on) => useGraphUi.setState({ includeProposed: on })} label={t('Vorschläge mitladen', 'Load proposals')} />
      </section>
    </aside>
  );
}
