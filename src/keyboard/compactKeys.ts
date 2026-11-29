/** A shortcut's keys as the cheat sheet and Settings show them: alternatives, each a sequence of chords, each a list of keycaps. */
export type KeyAlternatives = string[][][];

const isDigit = (cap: string | undefined) => cap !== undefined && /^\d$/.test(cap);

/**
 * Makes a shortcut's keycaps read once: an alternative whose caps equal an earlier one is dropped ("Ctrl -" for Zoom
 * out is listed once, not once for the main row and once for the numpad), and a run of three or more single-chord
 * alternatives that differ only in a final digit becomes one range ("Ctrl 1–9" for Open session 1–9).
 */
export function compactKeys(keys: KeyAlternatives): KeyAlternatives {
  const seen = new Set<string>();
  const unique = keys.filter((sequence) => {
    const caption = sequence.map((chord) => chord.join("\u0000")).join("\u0001");
    if (seen.has(caption)) return false;
    seen.add(caption);
    return true;
  });
  const result: KeyAlternatives = [];
  for (let index = 0; index < unique.length;) {
    const first = unique[index];
    const single = first.length === 1 && isDigit(first[0].at(-1));
    let end = index + 1;
    if (single) {
      const prefix = first[0].slice(0, -1).join("\u0000");
      while (end < unique.length && unique[end].length === 1 && unique[end][0].slice(0, -1).join("\u0000") === prefix
        && isDigit(unique[end][0].at(-1)) && Number(unique[end][0].at(-1)) === Number(unique[end - 1][0].at(-1)) + 1) end += 1;
    }
    if (single && end - index >= 3) {
      result.push([[...first[0].slice(0, -1), `${first[0].at(-1)}–${unique[end - 1][0].at(-1)}`]]);
      index = end;
    } else {
      result.push(first);
      index += 1;
    }
  }
  return result;
}
