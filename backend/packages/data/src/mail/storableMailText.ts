/**
 * Provider-supplied text as Postgres can store it: `text` and `jsonb` refuse U+0000 and `jsonb` refuses an unpaired
 * surrogate, which a decoded MIME header or body can hold. U+0000 becomes a space and an unpaired surrogate U+FFFD;
 * any other text is returned unchanged.
 */
export function storableMailText(value: string): string {
  return value.replaceAll("\u0000", " ").replace(/\p{Cs}/gu, "�");
}
