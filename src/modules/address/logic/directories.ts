/**
 * Verzeichnissuche (Anforderung 16): direkte Suchadressen zu Telefon- und Branchenbüchern und öffentlichen
 * Unternehmensregistern. Nur Verweise, die der Nutzer selbst im Browser öffnet (`openExternal`). GOTHAM ruft diese
 * Verzeichnisse nie selbst ab, speichert nichts daraus und erstellt keine Einwohnerlisten.
 *
 * Adressmuster laut Bericht C 5.5 (17.12.2026): Gelbe Seiten und North Data per Abruf bestätigt; Das Örtliche und
 * Das Telefonbuch antworteten Skripten mit 403 (Botschutz), ihr Muster stammt aus der Dokumentation und ist im Browser
 * nicht geprüft. Handels- und Unternehmensregister haben keine stabile Suchadresse; dort öffnet sich das Suchformular.
 */
import type { Bi } from '@/core/types';

export type DirectoryId = 'dastelefonbuch' | 'dasoertliche' | 'gelbeseiten' | 'northdata' | 'opencorporates' | 'unternehmensregister' | 'handelsregister';

export interface DirectoryLink {
  id: DirectoryId;
  label: string;
  url: string;
  /** phonebook: Telefonbuch (auch Privateinträge) · business: Branchen und Firmen · register: amtliches Register */
  kind: 'phonebook' | 'business' | 'register';
  /** search: Name und Ort stehen schon in der Adresse · form: Suchformular, Eingabe beim Anbieter */
  mode: 'search' | 'form';
  /** Muster per Abruf bestätigt (true) oder nur aus der Dokumentation (false) */
  verified: boolean;
  note: Bi;
}

const MAX_LEN = 120;

/** Eingabe für eine Suchadresse: Unicode vereinheitlicht, ohne Steuerzeichen, Leerraum zusammengefasst, begrenzt. */
export function cleanTerm(v: unknown): string {
  return String(v ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
}

/** Ein Pfadabschnitt oder Abfragewert, vollständig kodiert (Umlaute als UTF-8, auch „/", „&", „?", „#"). */
const enc = (s: string) => encodeURIComponent(s);

const PHONEBOOK_NOTE: Bi = {
  de: 'Öffnet die Suche beim Anbieter im Browser. Enthält auch private Einträge, soweit die Inhaber sie freigegeben haben; GOTHAM ruft das Verzeichnis nicht ab und speichert nichts daraus.',
  en: 'Opens the provider search in your browser. Also contains private entries where their owners have released them; GOTHAM does not query the directory and stores nothing from it.',
};
const BUSINESS_NOTE: Bi = {
  de: 'Öffnet die Suche beim Anbieter im Browser. GOTHAM ruft das Verzeichnis nicht selbst ab.',
  en: 'Opens the provider search in your browser. GOTHAM does not query the directory itself.',
};
const FORM_NOTE: Bi = {
  de: 'Keine direkte Suchadresse: Das Suchformular öffnet sich, Name und Ort dort eingeben.',
  en: 'No direct search address: the search form opens, enter name and place there.',
};

/** Hinweis zu lizenzierten Verzeichnisschnittstellen (Anforderung 16): ohne Vertrag nicht angebunden */
export const LICENSED_DIRECTORIES_NOTE: Bi = {
  de: 'Lizenzierte Schnittstellen der Verzeichnisverlage sind nur mit Vertrag nutzbar und nicht angebunden. Die Verweise hier nutzen die öffentlichen Suchseiten.',
  en: 'Licensed interfaces of the directory publishers require a contract and are not connected. The links here use the public search pages.',
};

/**
 * Suchadressen für Name und Ort. Ohne Namen gibt es nur die Formulare der Register. Ruft nichts ab.
 * Beispiel: `directoryLinks('Müller & Söhne', 'Köln')`
 */
export function directoryLinks(name: string, ort = ''): DirectoryLink[] {
  const n = cleanTerm(name);
  const o = cleanTerm(ort);
  const forms: DirectoryLink[] = [
    {
      id: 'unternehmensregister', label: 'Unternehmensregister', url: 'https://www.unternehmensregister.de/de', kind: 'register', mode: 'form',
      verified: true, note: FORM_NOTE,
    },
    {
      id: 'handelsregister', label: 'Handelsregister', url: 'https://www.handelsregister.de/rp_web/', kind: 'register', mode: 'form',
      verified: true, note: FORM_NOTE,
    },
  ];
  if (!n) return forms;
  return [
    {
      id: 'dastelefonbuch', label: 'Das Telefonbuch', kind: 'phonebook', mode: 'search', verified: false, note: PHONEBOOK_NOTE,
      url: `https://www.dastelefonbuch.de/Suche/${enc(n)}${o ? `/${enc(o)}` : ''}`,
    },
    {
      id: 'dasoertliche', label: 'Das Örtliche', kind: 'phonebook', mode: 'search', verified: false, note: PHONEBOOK_NOTE,
      url: `https://www.dasoertliche.de/?kw=${enc(n)}${o ? `&ci=${enc(o)}` : ''}`,
    },
    {
      id: 'gelbeseiten', label: 'Gelbe Seiten', kind: 'business', mode: 'search', verified: !!o, note: BUSINESS_NOTE,
      url: `https://www.gelbeseiten.de/suche/${enc(n)}/${enc(o || 'bundesweit')}`,
    },
    {
      id: 'northdata', label: 'North Data', kind: 'business', mode: 'search', verified: true, note: BUSINESS_NOTE,
      url: `https://www.northdata.de/?query=${enc(o ? `${n} ${o}` : n)}`,
    },
    {
      id: 'opencorporates', label: 'OpenCorporates', kind: 'business', mode: 'search', verified: false, note: BUSINESS_NOTE,
      url: `https://opencorporates.com/companies?q=${enc(n)}&jurisdiction_code=de`,
    },
    ...forms,
  ];
}
