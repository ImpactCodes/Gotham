/**
 * Fenster `conflict`: Konfliktakte als eigenes Fenster. Props `{ id }` mit `wikidata:Q…` oder `ucdp:<id>`; die Karte
 * übergibt für die Ebene „Konfliktzonen“ ihr Kartenobjekt als `{ item }` mit `props.conflictId`.
 */
import './conflict.css';
import { ConflictFileView, NoConflict } from './ConflictFile';

interface Props { id?: string; item?: { props?: { conflictId?: unknown } } }

export const conflictIdOf = (props: Props | null | undefined): string | null => {
  const id = props?.id ?? props?.item?.props?.conflictId;
  return typeof id === 'string' && /^(wikidata|ucdp):/.test(id) ? id : null;
};

export default function ConflictWindow({ props }: { windowId: string; props: Props | null }) {
  const id = conflictIdOf(props);
  if (!id) return <NoConflict />;
  return <div className="cf-win"><ConflictFileView key={id} id={id} variant="window" /></div>;
}
