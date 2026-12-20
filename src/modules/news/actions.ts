/** Aktionen an einer Meldung und an den Feeds; Menüs, Schaltflächen und Befehle nutzen dieselben Funktionen. */
import { Copy, ExternalLink, FolderPlus, MapPin, PanelRightOpen, PictureInPicture2, Sparkles } from 'lucide-react';
import { addToCase, askAi, openExternal, showOnMap } from '@/core/actions';
import { bus, type AiContextRef } from '@/core/bus';
import { tr } from '@/core/i18n';
import { isLeader } from '@/core/leader';
import { registry } from '@/core/registry-store';
import { rpc } from '@/core/rpc';
import { getSetting } from '@/core/settings';
import { useSources } from '@/core/source';
import { openView, openWindow, toast, toastError, type MenuItem } from '@/core/store';
import { allFeeds, isFeedEnabled, refreshFeed, useFeedStates, type NewsArticle, type NewsCluster, type NewsScope } from './logic';
import { articlesLabel, outletsLabel, shortSource, toGeoItem } from './present';
import { useNewsroom, type NewsroomTab } from './state';

/** Name des Anthropic-Schlüssels im Schlüsselspeicher (wie in der Statusanzeige der Hülle) */
const AI_SECRET = 'anthropic';
export const ARTICLE_WINDOW = 'article';
export const AI_SETUP_WINDOW = 'news-ai-setup';

export const openOriginal = (a: Pick<NewsArticle, 'url'>) => void openExternal(a.url);

export async function copyLink(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url);
    toast('ok', tr('Link kopiert', 'Link copied'));
  } catch {
    toast('error', tr('Kopieren nicht möglich', 'Copy failed'));
  }
}

/** Detailfenster mit allen Artikeln der Gruppe. Ohne `own` wird ein gemeinsames Fenster wiederverwendet. */
export function openReport(id: string, own = false): void {
  openWindow(ARTICLE_WINDOW, { id }, { id: own ? `article:${id}` : 'news-article' });
}

export function showReportOnMap(c: NewsCluster): void {
  const item = toGeoItem(c);
  if (!item) return void toast('info', tr('Zu dieser Meldung ist kein eindeutiger Ort bekannt.', 'No unambiguous place is known for this report.'));
  if (!bus.has('map:highlight') && !registry.views.has('map')) {
    return void toast('info', tr('Die Karte ist in diesem Build nicht enthalten.', 'The map is not part of this build.'));
  }
  showOnMap([item], c.lead.title);
}

export function addReportToCase(c: NewsCluster): Promise<boolean> {
  const a = c.lead;
  return addToCase({
    kind: 'article', id: a.id, label: a.title,
    data: {
      url: a.url, publisher: a.publisher, publishedAt: a.dateUnknown ? null : a.published_at, fetchedAt: a.fetched_at, clusterId: c.id,
      articles: c.articles.map((x) => ({ id: x.id, publisher: x.publisher, title: x.title, url: x.url, publishedAt: x.dateUnknown ? null : x.published_at })),
    },
  });
}

/**
 * Bereitet die Zusammenfassung durch GOTHAM AI vor; gesendet wird erst nach Bestätigung im KI-Bereich.
 * Ohne Schlüssel erscheint der Einrichtungshinweis, nie ein erfundener Text.
 */
export async function summarizeReport(c: NewsCluster): Promise<void> {
  if (!getSetting('ai.enabled')) return askAi('');
  let hasKey: boolean;
  try {
    hasKey = (await rpc('secrets.status', {})).some((s) => s.name === AI_SECRET && s.present);
  } catch (e) {
    return toastError(tr('Schlüsselstatus nicht lesbar', 'Key status not readable'), e);
  }
  if (!hasKey) return void openWindow(AI_SETUP_WINDOW, {}, { id: AI_SETUP_WINDOW });
  if (!registry.panels.has('ai') && !bus.has('ai:ask')) {
    return void toast('info', tr('GOTHAM AI ist in diesem Build nicht enthalten.', 'GOTHAM AI is not part of this build.'));
  }
  const list = c.articles.slice(0, 12);
  const context: AiContextRef[] = list.map((a) => ({
    kind: 'article', id: a.id, label: `${a.publisher}: ${a.title}`,
    data: { url: a.url, summary: a.summary, publishedAt: a.dateUnknown ? null : a.published_at, fetchedAt: a.fetched_at, agency: a.agency },
  }));
  const scope = `${articlesLabel(c.articles.length)}, ${outletsLabel(c.publishers.length)}`;
  askAi(tr(
    `Fasse diese Meldung in höchstens fünf Sätzen zusammen. Trenne, was alle Berichte übereinstimmend melden, von dem, was nur einzelne Redaktionen berichten, und nenne offene Fragen. Stütze dich nur auf die angehängten Artikel und nenne zu jeder Aussage die Redaktion.\n\n„${c.lead.title}“ (${scope})`,
    `Summarise this report in at most five sentences. Separate what all articles agree on from what only single newsrooms report, and name open questions. Rely only on the attached articles and name the newsroom for every statement.\n\n"${c.lead.title}" (${scope})`,
  ), context);
}

export interface ReportMenuOptions {
  /** Eintrag „Details“ weglassen, wenn das Menü schon in der Detailansicht steht */
  noDetails?: boolean;
}

/** Kontextmenü einer Meldung: Original, Link, Details, Karte, Akte, GOTHAM AI. */
export function reportMenu(c: NewsCluster, o: ReportMenuOptions = {}): MenuItem[] {
  const others = c.articles.filter((a) => a.id !== c.lead.id);
  const items: MenuItem[] = [
    { label: tr('Original öffnen', 'Open original'), icon: ExternalLink, run: () => openOriginal(c.lead) },
    ...(others.length ? [{
      label: tr('Weitere Berichte öffnen', 'Open other articles'), icon: ExternalLink,
      items: others.slice(0, 12).map((a) => ({ label: `${shortSource(a.publisher)}: ${a.title.length > 60 ? `${a.title.slice(0, 59)}…` : a.title}`, run: () => openOriginal(a) })),
    }] : []),
    { label: tr('Link kopieren', 'Copy link'), icon: Copy, run: () => void copyLink(c.lead.url) },
    { separator: true },
  ];
  if (!o.noDetails) {
    items.push(
      { label: tr('Details und alle Quellen', 'Details and all sources'), icon: PanelRightOpen, run: () => openReport(c.id) },
      { label: tr('In eigenem Fenster öffnen', 'Open in separate window'), icon: PictureInPicture2, run: () => openReport(c.id, true) },
    );
  }
  items.push(
    { label: tr('Auf Karte zeigen', 'Show on map'), icon: MapPin, disabled: !toGeoItem(c), run: () => showReportOnMap(c) },
    { label: tr('In Akte übernehmen', 'Add to case'), icon: FolderPlus, run: () => void addReportToCase(c) },
    { label: tr('GOTHAM AI: zusammenfassen', 'GOTHAM AI: summarise'), icon: Sparkles, run: () => void summarizeReport(c) },
  );
  return items;
}

/* ── Newsroom und Feeds ───────────────────────────────────────────────── */
export function openNewsroom(tab?: NewsroomTab): void {
  if (tab) useNewsroom.setState({ tab });
  openView('news');
}

/** Reihenfolge, in der kein Anbieter mehrere Anfragen direkt hintereinander bekommt */
function interleave<T extends { source: string }>(feeds: T[]): T[] {
  const seen = new Map<string, number>();
  return feeds
    .map((feed) => { const n = seen.get(feed.source) ?? 0; seen.set(feed.source, n + 1); return { feed, n }; })
    .sort((a, b) => a.n - b.n)
    .map((x) => x.feed);
}

/**
 * Ruft alle aktiven Feeds sofort ab, höchstens sechs gleichzeitig. Wirkt nur im führenden Fenster, weil nur dort
 * der Abrufdienst läuft. Das Ergebnis wird gemeldet, der Fortschritt steht in `useNewsroom.reload`.
 */
export async function reloadFeeds(scope?: NewsScope): Promise<void> {
  if (!isLeader()) {
    return void toast('info', tr('Die Feeds ruft das Hauptfenster ab. Bitte dort neu laden.', 'Feeds are fetched by the main window. Please reload there.'));
  }
  if (useNewsroom.getState().reload) return;
  const sources = useSources.getState().byId;
  const feeds = interleave(allFeeds().filter((f) => (!scope || f.scope === scope) && isFeedEnabled(f.id) && sources[f.source]?.enabled !== false));
  if (!feeds.length) return void toast('info', tr('Es sind keine Feeds aktiv.', 'No feeds are active.'));
  useNewsroom.setState({ reload: { done: 0, total: feeds.length } });
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < feeds.length) {
      const feed = feeds[next++];
      try { await refreshFeed(feed.id); } catch { /* der Zustand des Feeds nennt den Fehler */ }
      done += 1;
      useNewsroom.setState({ reload: { done, total: feeds.length } });
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(6, feeds.length) }, worker));
  } finally {
    useNewsroom.setState({ reload: null });
  }
  const states = useFeedStates.getState().byId;
  const failed = feeds.filter((f) => states[f.id]?.status === 'error').length;
  const good = feeds.filter((f) => states[f.id] && states[f.id].status !== 'error').length;
  if (!failed) toast('ok', tr(`${good} Feeds abgerufen`, `${good} feeds fetched`));
  else {
    toast(good ? 'warn' : 'error', tr(`${good} von ${feeds.length} Feeds abgerufen, ${failed} fehlgeschlagen`, `${good} of ${feeds.length} feeds fetched, ${failed} failed`), {
      label: tr('Feedzustände', 'Feed status'), run: () => openNewsroom('feeds'),
    });
  }
}
