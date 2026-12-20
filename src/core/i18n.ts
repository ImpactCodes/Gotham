import { useSettings } from './settings';
import type { Bi } from './types';

const isEn = () => useSettings.getState().values['general.language'] === 'en';

/** Außerhalb von Komponenten: tr('Ebenen', 'Layers') */
export const tr = (de: string, en: string) => (isEn() ? en : de);
export const bi = (b: Bi) => tr(b.de, b.en);
export const locale = () => (isEn() ? 'en-GB' : 'de-DE');

/** In Komponenten: const t = useT(); t('Ebenen', 'Layers') · t.bi(def) */
export function useT() {
  const en = useSettings((s) => s.values['general.language'] === 'en');
  return Object.assign((de: string, enText: string) => (en ? enText : de), {
    bi: (b: Bi) => (en ? b.en : b.de),
    locale: en ? 'en-GB' : 'de-DE',
  });
}
