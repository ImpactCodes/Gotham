/** Antwort passt nicht zum erwarteten Format, z. B. eine Fehlerseite mit HTTP 200. */
export class ParseError extends Error {
  override name = 'ParseError';
}
