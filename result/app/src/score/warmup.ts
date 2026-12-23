// Eight bars with a bit of everything common in piano music, for the engine to draw before anybody opens a score
// (engrave.ts "warm"). Nobody sees or hears them.
const note = (i: number, staff: 1 | 2, chord = false) => {
  const ex = chord ? "" : `<beam number="1">${i % 2 ? "end" : "begin"}</beam><notations>${i % 8 === 0 ? `<slur type="start" number="${staff}"/>` : i % 8 === 7 ? `<slur type="stop" number="${staff}"/>` : ""}${i % 4 ? "" : "<articulations><staccato/></articulations>"}</notations>`;
  return `<note>${chord ? "<chord/>" : ""}<pitch><step>${"CDEFGAB"[(i + (chord ? 2 : 0)) % 7]}</step>${i % 5 ? "" : "<alter>1</alter>"}<octave>${staff > 1 ? 3 : 5}</octave></pitch><duration>1</duration><voice>${staff > 1 ? 5 : 1}</voice><type>eighth</type>${i % 5 ? "" : "<accidental>sharp</accidental>"}<stem>up</stem><staff>${staff}</staff>${ex}</note>`;
};
const bar = (b: number) => `<measure number="${b + 1}">${b ? "" : '<attributes><divisions>2</divisions><key><fifths>-2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>'}`
  + '<direction placement="below"><direction-type><dynamics><p/></dynamics></direction-type><staff>1</staff></direction>'
  + Array.from({ length: 8 }, (_, i) => note(i, 1) + (i % 2 ? "" : note(i, 1, true))).join("")
  + "<backup><duration>8</duration></backup>" + Array.from({ length: 8 }, (_, i) => note(i, 2)).join("")
  + (b === 7 ? '<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>' : "") + "</measure>";

/** Made when asked for: a value made while loading would stay in the bundles that never use it (the panel's). */
export const warmupScore = (): string => `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${Array.from({ length: 8 }, (_, b) => bar(b)).join("")}</part></score-partwise>`;
