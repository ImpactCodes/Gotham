/**
 * Betreiber für Suche und Anzeige. Eingebaut ist ein Auszug häufiger ICAO-/IATA-Kennungen (ICAO Doc 8585, IATA-Codes);
 * Namen aus adsbdb-Abfragen kommen zur Laufzeit dazu (`learnAirline`). Fehlt ein Betreiber, bleibt nur die Kennung.
 */
export interface Airline { icao: string; iata: string | null; name: string }

const BUILTIN = `
DLH LH Lufthansa|CLH CL Lufthansa CityLine|GEC LH Lufthansa Cargo|EWG EW Eurowings|OCN 4Y Discover Airlines|CFG DE Condor|TUI X3 TUIfly
|DLA EN Air Dolomiti|SXS XQ SunExpress|BOX 3S AeroLogic|BCS QY European Air Transport (DHL)|DHK D0 DHL Air UK|DHX ES DHL International
|BAW BA British Airways|EXS LS Jet2|EZY U2 easyJet|EJU EC easyJet Europe|EZS DS easyJet Switzerland|RYR FR Ryanair|WZZ W6 Wizz Air
|WUK W9 Wizz Air UK|AFR AF Air France|TVF TO Transavia France|TRA HV Transavia|KLM KL KLM|MPH MP Martinair|SAS SK SAS
|NAX DY Norwegian|NSZ D8 Norwegian Air Sweden|FIN AY Finnair|ICE FI Icelandair|EIN EI Aer Lingus|BEL SN Brussels Airlines
|TAY 3V ASL Airlines Belgium|ABR AG ASL Airlines Ireland|LGL LG Luxair|CLX CV Cargolux|ICV C8 Cargolux Italia|SWR LX Swiss
|EDW WK Edelweiss|AUA OS Austrian|IBE IB Iberia|VLG VY Vueling|AEA UX Air Europa|VOE V7 Volotea|TAP TP TAP Air Portugal
|ITY AZ ITA Airways|AEE A3 Aegean|LOT LO LOT Polish Airlines|CSA OK Czech Airlines|TVS QS Smartwings|BTI BT airBaltic
|CTN OU Croatia Airlines|ROT RO TAROM|LZB FB Bulgaria Air|THY TK Turkish Airlines|PGT PC Pegasus|AFL SU Aeroflot|ELY LY El Al
|UAE EK Emirates|QTR QR Qatar Airways|ETD EY Etihad|SVA SV Saudia|MSR MS EgyptAir|RAM AT Royal Air Maroc|ETH ET Ethiopian Airlines
|DAL DL Delta|UAL UA United|AAL AA American Airlines|ACA AC Air Canada|FDX FX FedEx|UPS 5X UPS Airlines|GTI 5Y Atlas Air
|CKS K4 Kalitta Air|PAC PO Polar Air Cargo|ABW RU AirBridgeCargo|SIA SQ Singapore Airlines|CPA CX Cathay Pacific|AHK LD Air Hong Kong
|JAL JL Japan Airlines|ANA NH All Nippon Airways|NCA KZ Nippon Cargo Airlines|CCA CA Air China|CAO CA Air China Cargo
|CES MU China Eastern|CKK CK China Cargo Airlines|CSN CZ China Southern|KAL KE Korean Air|AIC AI Air India|QFA QF Qantas
|ANZ NZ Air New Zealand`;

const byIcao = new Map<string, Airline>();
const byIata = new Map<string, Airline[]>();

function add(a: Airline) {
  byIcao.set(a.icao, a);
  if (!a.iata) return;
  const list = byIata.get(a.iata) ?? [];
  byIata.set(a.iata, [...list.filter((x) => x.icao !== a.icao), a]);
}
for (const row of BUILTIN.split('|')) {
  const [icao, iata, ...name] = row.trim().split(/\s+/);
  if (icao && iata) add({ icao, iata, name: name.join(' ') });
}

export const airlineByIcao = (icao: string | null | undefined): Airline | null => (icao ? byIcao.get(icao.toUpperCase()) ?? null : null);

/** Name aus einer adsbdb-Antwort übernehmen; vorhandene Einträge behalten ihren IATA-Code, wenn keiner geliefert wird. */
export function learnAirline(icao: string | null | undefined, name: string | null | undefined, iata?: string | null): void {
  if (!icao || !name || !/^[A-Z]{3}$/.test(icao)) return;
  const old = byIcao.get(icao);
  add({ icao, iata: iata && /^[A-Z0-9]{2}$/.test(iata) ? iata : old?.iata ?? null, name });
}

/**
 * Flugnummer im IATA-Format (LH400, U2 1234) in ICAO-Rufzeichen umsetzen (DLH400). Mehrere Betreiber mit demselben
 * IATA-Code ergeben mehrere Kandidaten. Rufzeichen weichen bei manchen Betreibern von der Flugnummer ab (EZY98FB).
 */
export function callsignsForFlightNumber(text: string): string[] {
  const m = /^([A-Z0-9]{2})\s*(\d{1,4}[A-Z]?)$/.exec(text.trim().toUpperCase());
  if (!m || /^\d{2}$/.test(m[1])) return [];
  return (byIata.get(m[1]) ?? []).map((a) => `${a.icao}${m[2]}`);
}

/** Betreiber, deren Name, ICAO- oder IATA-Kennung zum Suchtext passt */
export function searchAirlines(text: string): Airline[] {
  const q = text.trim().toLowerCase();
  if (q.length < 2) return [];
  return [...byIcao.values()].filter((a) => a.icao.toLowerCase() === q || a.iata?.toLowerCase() === q || a.name.toLowerCase().includes(q));
}
