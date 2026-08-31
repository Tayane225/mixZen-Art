import type { TaxonomyEntry } from '#schemas.ts';

/**
 * The twenty seed families from spec section 4.2. Deliberately well-separated —
 * near-neighbour pairs (dancehall against reggae, zouglou against coupé-décalé)
 * are excluded from v1 because twenty rhythms named correctly beats forty named
 * confidently and wrongly. The zero-shot fallback covers everything else.
 *
 * `description` is consumed by BOTH the UI and the zero-shot CLAP text encoder,
 * so each one describes the SOUND — instrumentation and accent placement —
 * rather than the history.
 */
export const SEED_TAXONOMY: readonly TaxonomyEntry[] = [
  {
    slug: 'makossa',
    displayName: 'Makossa',
    region: 'West and Central Africa',
    description:
      'Cameroonian dance groove with a driving four-on-the-floor pulse, popping slap bass, bright horn stabs and crisp offbeat guitar chanks.',
    typicalMeter: '4/4',
    typicalTempoRange: [100, 130],
  },
  {
    slug: 'bikutsi',
    displayName: 'Bikutsi',
    region: 'West and Central Africa',
    description:
      'Fast Cameroonian six-eight groove built on hard triplet log-drum and balafon patterns, with dense percussive accents and a rolling compound feel.',
    typicalMeter: '6/8',
    typicalTempoRange: [120, 180],
  },
  {
    slug: 'soukous',
    displayName: 'Soukous',
    region: 'West and Central Africa',
    description:
      'Congolese dance music with fast interlocking clean electric guitar lines, snare-driven sebene sections and a bright, busy percussion bed.',
    typicalMeter: '4/4',
    typicalTempoRange: [120, 165],
  },
  {
    slug: 'coupe-decale',
    displayName: 'Coupé-décalé',
    region: 'West and Central Africa',
    description:
      'Ivorian club groove with heavy syncopated percussion loops, punchy kick patterns, atalaku shouts and repetitive rolling drum breaks.',
    typicalMeter: '4/4',
    typicalTempoRange: [110, 140],
  },
  {
    slug: 'afrobeat',
    displayName: 'Afrobeat',
    region: 'West and Central Africa',
    description:
      'Nigerian groove with a deep interlocking drum pattern, shekere and conga layers, tight horn sections and long hypnotic one-chord vamps.',
    typicalMeter: '4/4',
    typicalTempoRange: [95, 130],
  },
  {
    slug: 'highlife',
    displayName: 'Highlife',
    region: 'West and Central Africa',
    description:
      'Ghanaian groove with lilting offbeat guitar arpeggios, relaxed swung snare, warm horn lines and a buoyant mid-tempo dance pulse.',
    typicalMeter: '4/4',
    typicalTempoRange: [100, 140],
  },
  {
    slug: 'mbalax',
    displayName: 'Mbalax',
    region: 'West and Central Africa',
    description:
      'Senegalese groove dominated by sharp cracking sabar drum patterns, rapid talking-drum fills and dense polyrhythmic percussion over a driving pulse.',
    typicalMeter: '4/4',
    typicalTempoRange: [120, 160],
  },
  {
    slug: 'amapiano',
    displayName: 'Amapiano',
    region: 'Southern Africa',
    description:
      'South African house style with a deep resonant log-drum bassline, wide shaker and hi-hat patterns, airy piano chords and a spacious laid-back groove.',
    typicalMeter: '4/4',
    typicalTempoRange: [108, 120],
  },
  {
    slug: 'gnawa',
    displayName: 'Gnawa',
    region: 'North Africa and Middle East',
    description:
      'Moroccan trance groove with a low booming guembri bass line, metallic qraqeb castanet triplets and a rolling compound six-eight swing.',
    typicalMeter: '6/8',
    typicalTempoRange: [90, 130],
  },
  {
    slug: 'maqsum',
    displayName: 'Maqsum / Baladi',
    region: 'North Africa and Middle East',
    description:
      'Egyptian and Levantine four-beat darbuka pattern with a characteristic dum-tak-tak-dum-tak accent shape, riq jingles and warm hand-drum tone.',
    typicalMeter: '4/4',
    typicalTempoRange: [90, 140],
  },
  {
    slug: 'dabke',
    displayName: 'Dabke',
    region: 'North Africa and Middle East',
    description:
      'Levantine line-dance groove with a stomping accented downbeat, insistent tabla and derbake patterns and piercing mijwiz or synth lead lines.',
    typicalMeter: '4/4',
    typicalTempoRange: [110, 145],
  },
  {
    slug: 'son-clave',
    displayName: 'Son clave / Salsa',
    region: 'Caribbean and Latin America',
    description:
      'Cuban groove organised around a two-three or three-two clave, with tumbao conga patterns, montuno piano figures, timbale fills and bright brass.',
    typicalMeter: '4/4',
    typicalTempoRange: [150, 220],
  },
  {
    slug: 'reggae-one-drop',
    displayName: 'Reggae one-drop',
    region: 'Caribbean and Latin America',
    description:
      'Jamaican groove with an empty first beat, kick and rim landing together on beat three, offbeat skank guitar and organ, over a deep melodic bass.',
    typicalMeter: '4/4',
    typicalTempoRange: [60, 95],
  },
  {
    slug: 'samba',
    displayName: 'Samba',
    region: 'Caribbean and Latin America',
    description:
      'Brazilian two-beat groove with surdo bass drum on the second beat, rapid tamborim and pandeiro subdivisions and a dense agogo and cuica texture.',
    typicalMeter: '2/4',
    typicalTempoRange: [95, 135],
  },
  {
    slug: 'baiao',
    displayName: 'Baião',
    region: 'Caribbean and Latin America',
    description:
      'North-eastern Brazilian groove with a syncopated zabumba bass-drum pattern, dry triangle upbeats and accordion lead over a bouncing two-beat feel.',
    typicalMeter: '2/4',
    typicalTempoRange: [100, 140],
  },
  {
    slug: 'cumbia',
    displayName: 'Cumbia',
    region: 'Caribbean and Latin America',
    description:
      'Colombian groove with a steady guacharaca scrape, accented offbeat bass, tumbadora patterns and a swaying mid-tempo lilt under accordion melodies.',
    typicalMeter: '4/4',
    typicalTempoRange: [85, 115],
  },
  {
    slug: 'bhangra',
    displayName: 'Bhangra',
    region: 'South and Southeast Asia',
    description:
      'Punjabi groove driven by the loud dhol chaal pattern, with booming bass strokes, ringing treble stick accents and a strong danceable four-beat pulse.',
    typicalMeter: '4/4',
    typicalTempoRange: [90, 145],
  },
  {
    slug: 'teental',
    displayName: 'Teental',
    region: 'South and Southeast Asia',
    description:
      'Hindustani sixteen-beat tabla cycle in four equal divisions, with resonant bass strokes marking the sam and a clear tali and khali accent structure.',
    typicalMeter: '16-beat',
    typicalTempoRange: [60, 240],
  },
  {
    slug: 'gamelan-kotekan',
    displayName: 'Gamelan kotekan',
    region: 'South and Southeast Asia',
    description:
      'Balinese and Javanese interlocking metallophone figures, where two parts alternate to form one rapid shimmering line over cyclic gong punctuation.',
    typicalMeter: '4/4',
    typicalTempoRange: [80, 180],
  },
  {
    slug: 'rachenitsa',
    displayName: 'Rachenitsa',
    region: 'Balkans',
    description:
      'Bulgarian seven-eight dance grouped two-two-three, where the long final group gives a limping accent, driven by tapan strokes and rapid kaval or gaida melody.',
    typicalMeter: '7/8',
    typicalTempoRange: [130, 185],
  },
];
