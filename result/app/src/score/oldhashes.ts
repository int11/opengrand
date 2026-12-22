// Library pieces whose file has been corrected: the hashes of the texts before (scoreHash), under which their practice
// settings were kept until the piece's id became the key (prefs.ts prefsKey). A "*": that text was divided into other
// bars, so a repeat or a place in it is not one in today's. Nothing is added here any more.
const TEXT = `
mutopia-burgmuller-op100-01 d6b8fd3b be85a3d3*
mutopia-burgmuller-op100-02 cffd61d7 2c5db43d*
mutopia-burgmuller-op100-03 8dc2cd04 199b9515*
mutopia-burgmuller-op100-04 eb8a89c1 b61cbbc1*
mutopia-burgmuller-op100-05 46c47c9b 4bca72e0*
mutopia-burgmuller-op100-06 7a58b9a1 97d9233a*
mutopia-burgmuller-op100-07 47e56532 16f520ee da75b570*
mutopia-burgmuller-op100-08 ba7d8196 c535183c*
mutopia-burgmuller-op100-09 84104cd2 e36cb5cf*
mutopia-burgmuller-op100-10 475ec7fc d214234e*
mutopia-burgmuller-op100-11 5c4dac4f eb61b65b*
mutopia-burgmuller-op100-12 33306f68 21bc2857
mutopia-burgmuller-op100-13 f3e167c3 e6dc3c3b*
mutopia-burgmuller-op100-14 df78ae29 be24607c*
mutopia-burgmuller-op100-15 31ae1c58 15201b75*
mutopia-burgmuller-op100-16 b4ddd0c1 4b04246b*
mutopia-burgmuller-op100-17 158e372b 548c8799*
mutopia-burgmuller-op100-18 43da8ef7 2cbc0086*
mutopia-czerny-op821-001 456ea0e9
mutopia-czerny-op821-002 96566931
mutopia-czerny-op821-003 8ac5832d
mutopia-czerny-op821-004 2e4d8db3
mutopia-czerny-op821-005 a75aa32b
mutopia-czerny-op821-006 335c43f4 ecb8dbbf
mutopia-czerny-op821-007 f35ebe39
mutopia-czerny-op821-008 9515af38
mutopia-czerny-op821-009 30a33607
mutopia-czerny-op821-010 317cfc51
mutopia-czerny-op821-011 c2be6000
mutopia-czerny-op821-012 a8720abc
mutopia-czerny-op821-013 d1b59644
mutopia-czerny-op821-014 a2d46ef8
mutopia-czerny-op821-015 cd2294e2
mutopia-czerny-op821-016 d328cac9 8b3daf4a
mutopia-czerny-op821-017 402752c5
mutopia-czerny-op821-018 0fb37951
mutopia-czerny-op821-019 01f85b20
mutopia-czerny-op840-02 9b2a5a53 bd0668b0*
mutopia-czerny-op840-03 50f9010b 24255d34*
mutopia-czerny-op840-04 a0c58a60 05ecc9c8*
mutopia-czerny-op840-05 43b6d67f 4beba057*
mutopia-czerny-op840-06 759c8804 2f881a83*
mutopia-czerny-op840-07 94bbd0e3 4ec9f95d*
mutopia-czerny-op840-08 1af2ddf0 4cb02b7b*
mutopia-czerny-op840-09 6f73ea1f 2da117b9*
mutopia-czerny-op840-10 e1ef7ed1 1c9b7cc1 d2e4e5dc*
mutopia-clementi-op36-1-1 25b70a92 60ab2315*
mutopia-clementi-op36-1-2 f6ee358a 6c1351d3
mutopia-clementi-op36-1-3 2cc211ad
mutopia-kuhlau-op20-1-1 02e1ef9e e879394e 7d865a58*
mutopia-kuhlau-op20-1-2 18857198 e14d7996*
mutopia-kuhlau-op20-1-3 49145147
mutopia-beethoven-op49-1-1 b1429f70 0ea34fe3*
mutopia-beethoven-op49-1-2 ee5c9845
mutopia-beethoven-op49-2-1 473ed4e0 c7e0b800 590868fd*
mutopia-beethoven-op49-2-2 a999f024 f4093795
mutopia-beethoven-woo59 86b36942 39810ca1* 882046f9* 9350e5a6*
mutopia-beethoven-woo55 23a3f2f2
mutopia-bwv773 8fa9c0b0
mutopia-bwv774 543e9db2
mutopia-bwv775 db9ff11f
mutopia-bwv776 052cb730
mutopia-bwv778 d5494282
mutopia-bwv779 0ee92215
mutopia-bwv781 068b3acd
mutopia-bwv782 b177d886
mutopia-bwv784 a8d638cb
mutopia-bwv785 2c352bcd
mutopia-bwv786 3d8fb098
mutopia-bwv-anh113 283e9e05 6a6c7a77*
mutopia-bwv-anh115 171ef7be af87aa0d*
mutopia-bwv-anh116 62f0dd74 51af22a7*
mutopia-bwv-anh117b b8762e41 e251c41b*
mutopia-bwv-anh118 3e866648 160aa7b3*
mutopia-bwv-anh119 9baf6cc1 60c66aae*
mutopia-bwv-anh120 91bcadff 37683b53 6b044f88*
mutopia-bwv-anh121 e471e848 175642e0*
mutopia-bwv-anh126 94f2b4bc 2034d51d*
mutopia-bwv-anh127 016cd2e6 de51b726 35d681ca b48e894d*
mutopia-bwv-anh128 63d8deaf 6b49d1b8*
mutopia-bwv691 5161f9c5 82664cd9 1b56c16a*
mutopia-chopin-op28-04 66e6b859
mutopia-chopin-op28-06 24596229
mutopia-chopin-op28-07 24bcee1e
mutopia-chopin-op28-15 74937fca
mutopia-chopin-op28-20 2cf70819
mutopia-chopin-op64-1 1208f37d 4eef081d 274e8f9e*
mutopia-chopin-op69-2 f6906b91 4884e296*
mutopia-chopin-b130-1 664ac816 773f11d9
mutopia-schumann-op68-01 9da18fe3 e145bfb0*
mutopia-schumann-op68-02 323f617c 88622d5c*
mutopia-schumann-op68-03 0667236d
mutopia-schumann-op68-04 1c61f5ca
mutopia-schumann-op68-05 076076b0
mutopia-schumann-op68-06 10bf0248 454ec6ae*
mutopia-schumann-op68-07 7a3bd418 3a464048 647bbc57*
mutopia-schumann-op68-08 c0a6a8bb b8e1bfa6*
mutopia-schumann-op68-09 5534ba87
mutopia-schumann-op68-10 90e859ca
mutopia-schumann-op68-11 9fbccbe3 d5bd14ed da3ba706*
mutopia-schumann-op68-12 23caa33b 68c6054b*
mutopia-schumann-op68-13 baecaeb0 00b0aa15*
mutopia-schumann-op68-14 b0d5feda fe22d6ec*
mutopia-schumann-op68-16 d98d34c7 54b74aa4*
mutopia-schumann-op68-18 6e4a2d1f a7766228*
mutopia-schumann-op68-25 1eb86341 ddc34d2a*
mutopia-schumann-op68-26 535c6eb0 6017cdac 8ca2cf92*
mutopia-schumann-op68-32 a3c7b5d4 33eab3d5*
mutopia-schumann-op68-36 2bb24f58 3524b3be*
mutopia-chopin-op28-03 33ad95fb
mutopia-chopin-op28-05 ba5fba66
mutopia-chopin-op28-08 55e920fa
mutopia-chopin-op28-10 98de5daf ed91779d
mutopia-chopin-op28-11 8d66a3c2
mutopia-chopin-op28-12 6d5c571e
mutopia-chopin-op28-14 fdb24d8a
mutopia-chopin-op28-17 e11a04bd
mutopia-chopin-op28-18 cf5ccbf0 d356a2fa*
mutopia-chopin-op28-19 29d5b854 3a6ebc04
mutopia-chopin-op9-2 78903673 0eb348b8* 2fb0f4c4*
mutopia-chopin-op72-1 04adcb0a ba3365b6
mutopia-mozart-k545-2 90265c74 24ca5730*
mutopia-mozart-k545-3 2f31d011 e7b3c7cf*
mutopia-bwv772 dddb44f1
mutopia-bwv-anh131 acb5ac8f
mutopia-bwv801 d83fd656*
mutopia-bwv851-1 6814bbe6
mutopia-bwv860-1 b30cf731
mutopia-bwv817-5 7ca18380
mutopia-bwv825-1 3b9fb863
mutopia-bwv825-2 47fe63c5*
mutopia-bwv825-3 7945305c 4872bbc8*
mutopia-bwv825-4 78cb61d5*
mutopia-bwv825-5 dee8b7d3*
mutopia-bwv825-6 9e8cd0a8 241b3af6*
mutopia-bwv988-20 6d858ce4
mutopia-bwv988-29 f5f55d91
mutopia-bwv903-1 7aa3f816
mutopia-bwv1006a-3 7b92079e
mutopia-hanon-01 1c23c3b3
mutopia-hanon-02 4a71613a
mutopia-hanon-03 96e20d22
mutopia-hanon-04 ee1924b6
mutopia-hanon-05 a8f4f760
mutopia-hanon-06 35afa200
mutopia-hanon-07 d07c89dc
mutopia-hanon-08 45c79b0c
mutopia-hanon-09 bba51d40
mutopia-hanon-10 6257c4d2
mutopia-hanon-11 5e9f5ee2
mutopia-hanon-12 4358fcda
mutopia-hanon-13 e231be3e
mutopia-hanon-14 549697cc
mutopia-hanon-15 ad60a246
mutopia-hanon-16 473f0ede
mutopia-hanon-17 ca788a03
mutopia-hanon-18 ea24346f
mutopia-hanon-19 212bb5c1
mutopia-hanon-20 105679e9
mutopia-mozart-k331-1-2 a98b4382
mutopia-mozart-k331-1-5 e969ed60
mutopia-mozart-k457-2 bece77c1 ee62a88b
mutopia-mozart-k309-1 35dfb5a5*
mutopia-beethoven-op2-1-3 16be1510
mutopia-beethoven-op2-1-4 d23281a9 57e2be7f
mutopia-beethoven-op10-1-1 a2f7f019
mutopia-beethoven-op10-1-3 a242d317 952cf84e*
mutopia-beethoven-op10-2-1 925d2e35 e5e41850
mutopia-beethoven-op13-1 ce036b43 c733c895
mutopia-beethoven-op13-2 f8ffbaa8
mutopia-beethoven-op13-3 74fc10e3 19185137
mutopia-beethoven-op27-2-1 a5d3b185
mutopia-beethoven-op27-2-2 ceb05acf
mutopia-beethoven-op31-2-1 c3dcd424 98bc97fd*
mutopia-beethoven-op31-2-2 fa9d357c*
mutopia-beethoven-op78-1 895fbb13
mutopia-beethoven-op78-2 8b999781*
mutopia-beethoven-op79-3 d7c46ce7
mutopia-beethoven-op90-1 b725e700
mutopia-beethoven-op90-2 297b0f49
mutopia-beethoven-op76 50a28985 c8c60851
mutopia-beethoven-woo78 f97d3ddf
mutopia-haydn-xvi28-1 1f087155
mutopia-handel-aylesford-06 dddfa9f7
mutopia-handel-aylesford-07 1982a1f5
mutopia-handel-aylesford-16 267bfb4c
mutopia-handel-aylesford-17 e68b5f3c
mutopia-cpe-bach-h288 39a948dc
mutopia-field-nocturne-5 5ccf68f8
mutopia-chopin-op28-01 0d18cd4d
mutopia-chopin-op28-23 d4349564
mutopia-chopin-op9-1 5fe99c81 5fd4b4d2
mutopia-chopin-op9-3 a5bcf580 51c3afec*
mutopia-chopin-op27-2 2ea5ff16
mutopia-chopin-op10-2 53504273
mutopia-chopin-op10-5 fa5282d1
mutopia-chopin-op10-12 6a09c409
mutopia-chopin-op25-1 58aae014
mutopia-chopin-op25-2 2a99c346
mutopia-chopin-op66 b8a40430
mutopia-chopin-op23 77fa0036
mutopia-chopin-op35-4 ff1c0a93
mutopia-schumann-op15-01 029eba08
mutopia-schumann-op124-16 49c852db
mutopia-schubert-d899-1 83b3a71b
mutopia-schubert-d899-3 d917fa24 3304b742
mutopia-schubert-d935-2 81449590
mutopia-schubert-d935-3 86cdf661
mutopia-schubert-d935-4 833fd1ac
mutopia-mendelssohn-op30-6 f467e517
mutopia-mendelssohn-op85-1 403b8e6d
mutopia-brahms-op118-2 d0eed136
mutopia-liszt-s172-1 1ed77f39
mutopia-liszt-s172-3 b6d4d7c5
mutopia-liszt-s172-4 8708f79f
mutopia-tchaikovsky-op37-01 360d3b08
mutopia-tchaikovsky-op59 3303ebdc 8f957705*
mutopia-grieg-op54-3 9fff033c
mutopia-debussy-l66-1 501fc0c6
mutopia-debussy-l75-3 e0479d71
mutopia-satie-gnossienne-2 2881818c 3ca176a9
mutopia-satie-enfantillages-1 68c3923e
mutopia-satie-croquis-3 ef06bef9
mutopia-scriabin-op11-1 dbd79830
mutopia-scriabin-op16-2 86b1541f
mutopia-scriabin-op16-3 09f5a952 cd2e9ed6
mutopia-scriabin-op16-5 9e2ea306
mutopia-albeniz-op71-6 b7e32224 3a39e7ff*
mutopia-joplin-something-doing fc5bba1f
mutopia-joplin-breeze-alabama e2501da1
mutopia-joplin-bethena 9a3f32b3
mutopia-joplin-magnetic 3f3020a8
mutopia-joplin-search-light 86f7b9a5
nifc-chopin-op64-2 f749710e
nifc-chopin-op15-1 3d7b236b
nifc-chopin-op15-2 ecece966
nifc-chopin-op55-1 299891f2
nifc-chopin-op6-1 0414b5c3
nifc-chopin-op6-2 526a0a62 ebc1ea96
nifc-chopin-op7-1 c36609d8
nifc-chopin-op7-2 a2976d21
nifc-chopin-op17-1 bc5dfbda
nifc-chopin-op17-3 3f8f7ab5
nifc-chopin-op17-4 ee9d856f
nifc-chopin-op50-3 c01cdb2b
nifc-chopin-op26-1 ee91d2cb
nifc-chopin-op28-24 42b1ef94
nifc-chopin-op29 3b1dc2d2
nifc-chopin-op51 ed418cd1
nifc-chopin-op47 77cc1b7c
nifc-chopin-op52 f8b9ee51
nifc-chopin-op57 9df17203
nifc-chopin-op60 0583f28a
nifc-chopin-op19 edd06851
nifc-chopin-op16 246608ea
nifc-chopin-op35-2 9da75da9
nifc-chopin-gsharpm 8000a701`;

/** The hashes of the piece's earlier texts, the newest first; `bars`: its bars are still the same ones. */
export function oldHashes(id: string): { hash: string; bars: boolean }[] {
  const line = TEXT.split("\n").find((l) => l.startsWith(id + " "));
  return (line?.split(" ").slice(1) ?? []).map((h) => ({ hash: h.replace("*", ""), bars: !h.endsWith("*") }));
}
