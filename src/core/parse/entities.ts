const XML: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

// U+00A0 bis U+00FF in Reihenfolge
const LATIN1 = (
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo ' +
  'frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve ' +
  'Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ' +
  'ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'
).split(' ');

const NAMED: Record<string, string> = {
  ...Object.fromEntries(LATIN1.map((name, i) => [name, String.fromCharCode(0xa0 + i)])),
  OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', Yuml: 'Ÿ', fnof: 'ƒ', circ: 'ˆ', tilde: '˜',
  ensp: ' ', emsp: ' ', thinsp: ' ', zwnj: '‌', zwj: '‍', lrm: '‎', rlm: '‏',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', dagger: '†', Dagger: '‡',
  bull: '•', hellip: '…', permil: '‰', prime: '′', Prime: '″', lsaquo: '‹', rsaquo: '›', euro: '€', trade: '™',
  larr: '←', uarr: '↑', rarr: '→', darr: '↓', harr: '↔', minus: '−', infin: '∞', asymp: '≈', ne: '≠', le: '≤', ge: '≥',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', mu: 'μ', pi: 'π', sigma: 'σ', omega: 'ω', Omega: 'Ω',
  hyphen: '‐', dash: '‐', num: '#', lpar: '(', rpar: ')', comma: ',', period: '.', colon: ':', semi: ';', excl: '!', quest: '?',
  sol: '/', bsol: '\\', lsqb: '[', rsqb: ']', lowbar: '_', ast: '*', plus: '+', equals: '=', commat: '@', percnt: '%', dollar: '$',
  NewLine: '\n', Tab: '\t',
  ccaron: 'č', Ccaron: 'Č', cacute: 'ć', Cacute: 'Ć', zcaron: 'ž', Zcaron: 'Ž', eogon: 'ę', aogon: 'ą', lstrok: 'ł', Lstrok: 'Ł',
  nacute: 'ń', sacute: 'ś', Sacute: 'Ś', zacute: 'ź', zdot: 'ż', gbreve: 'ğ', scedil: 'ş', Scedil: 'Ş', inodot: 'ı', Idot: 'İ', abreve: 'ă',
};

// Numerische Verweise auf 0x80–0x9F meinen nach HTML-Standard Windows-1252
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

const codePoint = (n: number): string => {
  if (n >= 0x80 && n <= 0x9f) return CP1252[n - 0x80];
  if (!n || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '�';
  return String.fromCodePoint(n);
};

/** Löst Zeichenverweise genau einmal auf. Unbekannte bleiben unverändert stehen. */
export const decodeEntities = (s: string): string =>
  s.includes('&')
    ? s.replace(/&(?:#[xX]([0-9a-fA-F]{1,6})|#(\d{1,7})|([A-Za-z][A-Za-z0-9]{1,30}));/g, (all, hex, dec, name) =>
        hex ? codePoint(parseInt(hex, 16)) : dec ? codePoint(Number(dec)) : (XML[name] ?? NAMED[name] ?? all))
    : s;
