// The start of a repeat that is not written. A repeat's end goes back to the start sign before it, else to where the
// last repeat ended: |: A :| B :| plays A A B B. The engraver goes back to the start sign of A, or to the beginning,
// for both ends, so B would bring A along a third time. The missing sign is put in, and drawn: it is what is played.

const REPEAT = /<repeat\b[^>]*\bdirection\s*=\s*["'](forward|backward)["']/g;
const SIGN = '<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>';

export function startRepeats(xml: string): string {
  const all = [...xml.matchAll(REPEAT)].map((m) => m[1]);
  if (all.filter((d) => d === "backward").length < 2) return xml;
  return xml.replace(/(<part\s[^>]*[^/>]>)([\s\S]*?)(?=<\/part>)/g, (_, head: string, body: string) => {
    const bars = body.split(/(?=<measure\b)/);
    const turns = bars.map((b) => [...b.matchAll(REPEAT)].map((m) => m[1]));
    let from = -1; // where the section after the last repeat begins, until a start sign says so itself
    bars.forEach((_, i) => {
      if (turns[i].includes("forward")) from = -1;
      if (!turns[i].includes("backward")) return;
      if (from >= 0 && from <= i && !/<ending\b/.test(bars[from])) {
        bars[from] = bars[from].replace(/<barline\b[^>]*\blocation\s*=\s*["']left["'][^>]*>[\s\S]*?<\/barline>/, "").replace(/^<measure\b[^>]*>/, (m) => m + SIGN);
      }
      // the endings that follow belong to the repeat that ends here
      from = i + 1;
      while (from < bars.length && /<ending\b[^>]*\btype\s*=\s*["']start["']/.test(bars[from])) {
        while (from < bars.length && !/<ending\b[^>]*\btype\s*=\s*["'](stop|discontinue)["']/.test(bars[from]) && !turns[from].includes("backward")) from++;
        if (turns[from]?.includes("backward")) return;
        from++;
      }
    });
    return head + bars.join("");
  });
}
