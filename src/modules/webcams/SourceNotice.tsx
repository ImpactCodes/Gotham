/** Zeigt, welche Kameralisten gerade nicht abrufbar sind, und was stattdessen zu sehen ist. */
import { useState } from 'react';
import { RefreshCw, TriangleAlert } from 'lucide-react';
import { tr, useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { failLabel, type SourceError } from '@/core/source';
import { Button, Icon, Tooltip } from '@/ui';
import { loadGroup, type CameraGroup, type ProviderState } from './logic';

const SHORT: Record<CameraGroup, string> = { base: 'Eigene', finland: 'Digitraffic', london: 'TfL', windy: 'Windy' };
export const GROUP_NAME: Record<CameraGroup, { de: string; en: string }> = {
  base: { de: 'Eigene Kameras', en: 'Own cameras' },
  finland: { de: 'Digitraffic (Finnland)', en: 'Digitraffic (Finland)' },
  london: { de: 'TfL (London)', en: 'TfL (London)' },
  windy: { de: 'Windy', en: 'Windy' },
};

/** Name einer weiteren Kameraliste (offene Behördenlisten, foto-webcam.eu, beliebteste Windy-Kameras in Deutschland) */
export function providerName(p: Pick<ProviderState, 'group' | 'sourceId'>): string {
  if (p.group === 'windyDe') return tr('Windy (beliebteste in Deutschland)', 'Windy (most popular in Germany)');
  return registry.sources.get(p.sourceId)?.name ?? p.sourceId;
}

export function SourceNotice({ errors, sources = [] }: { errors: Partial<Record<CameraGroup, SourceError>>; sources?: ProviderState[] }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const failed = (Object.keys(errors) as CameraGroup[]).filter((g) => errors[g]);
  const failedLists = sources.filter((s) => s.error);
  if (!failed.length && !failedLists.length) return null;
  const retry = () => {
    setBusy(true);
    void Promise.allSettled([...failed.filter((g) => g !== 'windy'), ...failedLists.map((s) => s.group)].map((g) => loadGroup(g))).finally(() => setBusy(false));
  };
  // Ohne gelungenen Abruf zeigt eine Liste ihre geprüfte Grundauswahl (zwei Kameras je Liste), sonst ihren letzten Stand
  const fallback = failed.some((g) => g === 'finland' || g === 'london') || failedLists.some((s) => s.count > 0 && !s.loadedAt);
  const kinds = [...new Set([...failed.map((g) => failLabel(errors[g]!.kind)), ...failedLists.map((s) => failLabel(s.error!.kind))])];
  const detail = [
    ...failed.map((g) => `${t.bi(GROUP_NAME[g])}: ${failLabel(errors[g]!.kind)} (${errors[g]!.message})`),
    ...failedLists.map((s) => `${providerName(s)}: ${failLabel(s.error!.kind)} (${s.error!.message})${s.loadedAt ? t(', letzter Stand bleibt', ', last state kept') : ''}`),
  ].join(' · ');
  return (
    <div className="cam-notice" role="status" data-cam="source-errors">
      <Icon icon={TriangleAlert} size="sm" />
      <Tooltip content={detail}>
        <span className="cam-notice-text" tabIndex={0}>
          <b>{t(failed.length + failedLists.length === 1 ? 'Liste nicht abrufbar' : 'Listen nicht abrufbar', failed.length + failedLists.length === 1 ? 'List not available' : 'Lists not available')}:</b>{' '}
          {[...failed.map((g) => SHORT[g]), ...failedLists.map((s) => providerName(s))].join(', ')}
          <span className="ui-faint"> ({kinds.join(', ')})</span>
          {fallback && <> · {t('gezeigt wird die geprüfte Grundauswahl', 'showing the verified base selection')}</>}
        </span>
      </Tooltip>
      <Button size="sm" variant="ghost" icon={RefreshCw} loading={busy} onClick={retry}>{t('Erneut', 'Retry')}</Button>
    </div>
  );
}
