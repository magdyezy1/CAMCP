/**
 * The words of a report file (the PDF, the workbook, a chart's SVG): English only (r25-report-en; owner, 2026-11-23: "Stay if to
 * posses no extra delays, removr if its a hassle"; it was a hassle). A presentation that still says `artifact_language: "ar"` is
 * accepted (src/report-packs.ts) and gets these same words; nothing stored is rewritten. AMCP's own names pass through `text`,
 * `result` and `metric`, which are the identity: the English words are the keys, as the website's `uiText` has it. A name a provider
 * wrote, in Arabic script or any other, is data and is never changed by any of them.
 */
export function artifactLocale() {
  return {
    language: 'en' as const,
    text: (value: string) => value,
    result: (value: string) => value,
    metric: (value: string, _custom: Set<string>) => value,
  };
}
