# Commercial licensing

OpenGrand is offered under two licenses (dual licensing):

1. **GNU GPL v3** with the [additional permission](../LICENSE-EXCEPTION.md) for combining it with Kawai's system
   firmware - free of charge, for everyone, for any purpose, as long as you follow the GPL. This covers
   personal use, modification and redistribution of source and binaries under the GPL.
2. **A commercial license** from the copyright holder, for uses the GPL does not allow - for example
   shipping OpenGrand (or code from it) inside a closed-source product or app, combining it with other
   proprietary software, or distributing it without providing the Corresponding Source.

## Who can grant a commercial license

The project maintainer holds the copyright in OpenGrand, together with the rights contributors license to
the maintainer under the [Contributor License Agreement](CLA.md). That agreement is what makes it possible
to offer a commercial license covering the whole project.

A commercial license covers OpenGrand's own code only. It does not grant any rights in Kawai's firmware,
trademarks or other assets, and it does not change the requirement that you obtain Kawai's software
yourself.

## What a commercial license cannot cover

These parts belong to others. They keep their own terms in every build, whatever the license for OpenGrand's own
code. The full list with copyright lines is [NOTICE](NOTICE).

| Part | License | In a closed-source product |
|---|---|---|
| Scores under CC BY-SA, 172 pieces, and their first-bar pictures (`result/app/score-library/`) | CC BY-SA 2.5 / 3.0 / 4.0 | They cannot be relicensed. Leave them out, or ship them under CC BY-SA with credit and without technical locks. |
| Scores under CC BY, 131 pieces, and their pictures | CC BY 3.0 / 4.0 | Allowed with credit and the note that they were changed. |
| Scores in the public domain or CC0, 477 pieces | - | No conditions. |
| Verovio | LGPL-3.0 | Keep it a separate file that the user can replace, ship the LGPL and GPL texts and the notice, offer its source, and do not forbid modifying it or reverse engineering for debugging such changes. |
| ONNX Runtime Web | MIT | Keep the notices. |
| Basic Pitch model and the code that follows it | Apache-2.0 | Keep the license, the notice and the note of changes. |
| Code that follows Transkun | MIT | Keep the notice. |
| Libraries in the Android app | Apache-2.0, BSD 3-Clause | Keep the notices. |
| homr, Audiveris | AGPL-3.0 | Not included. The user installs them and the desktop app starts them as separate programs. Shipping them brings the AGPL's conditions with them. |

License of the Basic Pitch model and license of its training data are two questions. The model is published under
Apache-2.0. Part of the recordings it was trained on (among them MAESTRO) is licensed for non-commercial use only.
Take advice before selling a product that contains the model, or leave `audio-models/` out.

`score-library/` can be replaced by one with fewer pieces.

## How to ask

Open a GitHub issue titled **"Commercial license inquiry"** with a short description of the intended use
(no confidential details needed at first), or contact the maintainer through the contact options on the
maintainer's GitHub profile. Terms are agreed case by case.

If you are unsure whether your use needs a commercial license, ask - most non-commercial and open-source
uses do not.
