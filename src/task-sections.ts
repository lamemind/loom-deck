// The sections of a task file, read as the scripts of the plugin read them: a line `## ` begins one, and a fence does not
// suspend it.
const HEADING_RE = /^## /;

/** The lines of the sections whose heading matches. */
export function sectionLines(text: string | null, heading: RegExp): string[] {
  const foundLines: string[] = [];
  let inSection = false;
  for (const line of (text ?? '').split(/\r?\n/)) {
    if (HEADING_RE.test(line)) inSection = heading.test(line);
    else if (inSection) foundLines.push(line);
  }
  return foundLines;
}

/** The numbers of the ids `DLV<n>` that a text names. */
export const idNumbers = (text: string): number[] => [...text.matchAll(/DLV(\d+)/g)].map((match) => Number(match[1]));
