# Score library — sources and licenses

Every file listed in `index.json` is here with where it comes from and its license. The license is checked per file
(the encoding / edition, not only the composer's dates). A file goes into `index.json` only after it loads and renders
in the app's engine (`tests/score.library.test.ts` renders every listed file).

| id | file | composer — title | source | license | attribution required | checked |
|---|---|---|---|---|---|---|
| og-minuet-g | `score-samples/minuet_g.musicxml` | Petzold — Minuet in G major, BWV Anh. 114 | written for OpenGrand | CC0-1.0 | no | 2026-12-06 |

## Rules for adding a file

- Accepted: public domain dedication / mark, CC0, CC BY, CC BY-SA (the file stays under CC BY-SA; its attribution
  text goes into `index.json` `attribution` and `docs/NOTICE`).
- Not accepted: NonCommercial (NC) or NoDerivatives (ND) licenses, files without a stated license, user uploads whose
  rights the uploader only asserts (musescore.com and datasets built from it).
- A file converted from another format (e.g. LilyPond → MusicXML) keeps the license of its source file.
