import type { CSSProperties } from 'react';
import type { Metadata } from 'next';

import { MIN_LABEL_CONFIDENCE } from '@repo/core/caption.ts';
import { SELECTABLE_LANGUAGES } from '@repo/core/languages.ts';
import { GENRE_PRESETS, SEED_TAXONOMY } from '@repo/core/taxonomy.ts';

/**
 * What the app does, in the order it does it.
 *
 * A server component with no state: the nav has linked here since the first
 * day and this is a page someone reads once, from the back of a room, while
 * the person who built it is talking over it.
 *
 * The counts come from the taxonomy and the language list rather than from
 * prose, so a family added to core cannot leave this page quietly claiming the
 * old number. The timings cannot be derived that way — they are measurements
 * of one machine on one day, so they are written down, dated by the hardware
 * they name, and left alone.
 */

export const metadata: Metadata = {
  title: 'How it works · mixZen Art',
  description:
    'The pipeline end to end: what each stage measures, how long it takes on a laptop with no GPU, and where it is wrong.',
};

const REGIONS = [...new Set(SEED_TAXONOMY.map((entry) => entry.region))];

/**
 * Bars are drawn against the slowest whole run, so the total fills the row and
 * nothing else can overflow it. Scaling to the fastest would push the 13-second
 * beat-tracking case past the end of its own chart.
 */
const SCALE_SEC = 23;

interface Stage {
  name: string;
  /** As measured, ranges included. The bar rounds; this does not. */
  time: string;
  /** Seconds. Equal values draw a plain bar, unequal ones draw the spread. */
  lo: number;
  hi: number;
  role: 'stage' | 'summary';
}

const STAGES: readonly Stage[] = [
  { name: 'Decode and excerpt search', time: '0.5s', lo: 0.5, hi: 0.5, role: 'stage' },
  { name: 'Beat tracking', time: '9–13s', lo: 9, hi: 13, role: 'stage' },
  { name: 'Groove fingerprint', time: '2.8s', lo: 2.8, hi: 2.8, role: 'stage' },
  { name: 'CLAP embedding', time: '3.8–5.7s', lo: 3.8, hi: 5.7, role: 'stage' },
  { name: 'Whole run', time: '18–23s', lo: 18, hi: 23, role: 'summary' },
  { name: 'The same file again', time: '0.2s', lo: 0.2, hi: 0.2, role: 'summary' },
];

/**
 * The one cast on this page. Custom properties are how the bar gets two lengths
 * without six near-identical rules, and CSSProperties has no index signature
 * for them.
 */
function barLengths(stage: Stage): CSSProperties {
  return {
    '--lo': `${((stage.lo / SCALE_SEC) * 100).toFixed(1)}%`,
    '--hi': `${((stage.hi / SCALE_SEC) * 100).toFixed(1)}%`,
  } as CSSProperties;
}

export default function About() {
  return (
    <main className="about">
      <header className="about-head">
        <span className="eyebrow data">The pipeline, end to end</span>
        <h1>How it works</h1>
        <p className="about-lead">
          Six steps run between choosing a rhythm and having a video of it. This page says what each
          one measures, how long it takes, and where it is wrong.
        </p>
        <p className="about-sub">
          Every figure below was measured on the laptop this was built on: an Intel i5-7200U, two
          physical cores, no GPU. Nothing here is a benchmark from better hardware.
        </p>
      </header>

      <section className="about-step">
        <p className="about-step-n data">Step 01</p>
        <div className="about-step-body">
          <h2>Pick a style, or upload one</h2>
          <p>
            The studio opens on {SEED_TAXONOMY.length} rhythm families drawn from {REGIONS.length}{' '}
            regions: {/* Comma-terminated rather than joined with a final "and", because
                          half these region names contain an "and" of their own. */}
            {REGIONS.join(', ')}. Choosing one skips measurement: the family already carries a
            typical tempo and meter, and those are what drive the caption.
          </p>
          <p>
            It also offers {GENRE_PRESETS.length} contemporary genre presets, from hip-hop and R&B
            to house and drum and bass. A preset is a production brief, not a measured family: it
            has its own tempo range and palette, but the analyser was never trained to recognise it
            from audio.
          </p>
          <p>
            The other route is to upload audio. Then the app measures that recording instead, and
            the song is generated from a groove that exists rather than from a category. It is the
            more interesting route and the slower one, which is what the next step is about.
          </p>
        </div>
      </section>

      <section className="about-step">
        <p className="about-step-n data">Step 02</p>
        <div className="about-step-body">
          <h2>Measure the rhythm</h2>
          <p>
            Measurement does not look at the whole file. It scores every 30-second window by the
            tenth percentile of its frame loudness (the floor, not the average) and measures the
            one window whose floor is highest. A window holding a single cymbal crash over silence
            has a high average and a low floor. A verse played all the way through has both. Scoring
            on the floor picks the verse, and skips intros, fade-ins and outros without being told
            anything about song structure.
          </p>
          <p>
            So what comes back describes 30 seconds of a recording, chosen by the machine, and the
            app reports which 30 seconds it used.
          </p>

          <figure className="about-figure">
            <h3>Where the 18 to 23 seconds go</h3>
            <dl className="about-stages">
              {STAGES.map((stage) => (
                <div key={stage.name} data-role={stage.role}>
                  <dt>{stage.name}</dt>
                  <dd>
                    {/* The bar restates the number beside it, so it is drawn for
                        the eye only and named nowhere in the accessibility tree. */}
                    <span className="about-bar" style={barLengths(stage)} aria-hidden="true" />
                    <span className="about-bar-time data">{stage.time}</span>
                  </dd>
                </div>
              ))}
            </dl>
            <figcaption>
              One 60-second file. Bars run against the 23-second worst case; where a stage has a
              range, the faint part of its bar is the spread between the fastest and slowest runs
              seen. Beat tracking is over half the wait, which is why it is the stage still worth
              attacking.
            </figcaption>
          </figure>

          <p>
            Measure the same file twice and the second run takes about 0.2 seconds. The cache is
            keyed on a hash of the audio itself rather than the filename, so a renamed copy still
            hits it, and an edited file with the same name does not.
          </p>
        </div>
      </section>

      <section className="about-step">
        <p className="about-step-n data">Step 03</p>
        <div className="about-step-body">
          <h2>Turn the measurement into a caption</h2>
          <p>
            The generator takes words, not numbers, so the profile becomes a sentence: the family
            name where there is one, the tempo, the meter, and whatever the swing and syncopation
            figures actually support saying. A name the analyser holds at under{' '}
            {MIN_LABEL_CONFIDENCE.toFixed(2)} confidence is left out of that sentence altogether,
            rather than being asserted quietly and hoped over. The studio shows you the caption it
            sent.
          </p>
        </div>
      </section>

      <section className="about-step">
        <p className="about-step-n data">Step 04</p>
        <div className="about-step-body">
          <h2>Compose the song</h2>
          <p>
            Claude, through the Anthropic API, writes the song as a score: sections, drum patterns
            step by step, and bass, chord and melody lines, at exactly the tempo and meter the brief
            gives it. This app’s own synthesizer then plays that score into audio, which is why the
            music video’s beat grid matches the song exactly. Nothing is sung: Claude writes notes,
            not sound, so lyrics shape the melody’s phrasing instead. It is paid per use, a few cents
            a song.
          </p>
          <p>
            When Claude cannot answer — no key on this server, a refusal, no network — the app plays a
            track made earlier from the same kind of caption, labels it as from the library, says
            why, and prints the date it was really made. Those library tracks were made with ACE-Step
            and can have vocals in any of {SELECTABLE_LANGUAGES.length} languages. That label is not a
            disclaimer bolted on afterwards. A demonstration that quietly serves a pre-made track has
            stopped demonstrating anything.
          </p>
        </div>
      </section>

      <section className="about-step">
        <p className="about-step-n data">Step 05</p>
        <div className="about-step-body">
          <h2>Publish it</h2>
          <p>
            A finished track can be listed in the market with a title, a name to publish under, an
            optional description and price, and its music video if one has been made. The studio
            publishes from its own stored copy of the song, never from a link the browser hands it,
            and only once the maker confirms they hold the rights to publish it. Publishing the same
            song twice opens the listing it already has. The listings themselves are rows in a
            SQLite file on disk.
          </p>
        </div>
      </section>

      <section className="about-step">
        <p className="about-step-n data">Step 06</p>
        <div className="about-step-body">
          <h2>Make a video</h2>
          <p>
            There are two kinds, and every finished video says which it is. The procedural video is
            drawn by ffmpeg on this machine — no model and no GPU — at about 2.1 times realtime, so
            a minute of song takes something under half a minute. Its cuts land on a beat grid, and
            where that grid comes from is the part worth reading in the limits below.
          </p>
          <p>
            The AI video is made by LTX’s audio-to-video model, a paid service. One request takes at
            most twenty seconds of audio, so the song is cut into segments on bar and phrase lines,
            each segment is generated against its own slice of the song, and the pieces are joined
            and laid over the original recording. The price is shown, and has to be confirmed,
            before anything is sent; without an API key on the server the option says it is
            unavailable.
          </p>
        </div>
      </section>

      <section className="about-note">
        <h2>Why the analyser is a service and not a script</h2>
        <p>
          Importing the analysis stack costs 32 seconds. Warming it far enough that the first real
          measurement runs at full speed costs about 75 more. Pay that inside a request and the
          first upload of a demonstration takes nearly two minutes while everyone watches, which is
          an awkward thing to talk over.
        </p>
        <p>
          So the analyser is a resident FastAPI process on 127.0.0.1:8001, started before the
          demonstration and warm by the time anyone uploads anything. The web app streams NDJSON
          from it and shows each stage as it lands, rather than holding a spinner for twenty seconds
          and then producing everything at once.
        </p>
      </section>

      <section className="about-note">
        <h2>Where the time went</h2>
        <p>
          The first working version measured a 60-second file in 38.5 seconds, and the groove stage
          alone was 16.3 of them.
        </p>
        <p>
          Almost all of that was scipy. Separating the percussive part of the signal runs a median
          filter over a spectrogram twice, and handing scipy a 2-D array with a size of (1, 31)
          sends it down its generic N-dimensional path. Passing each row on its own, as a genuinely
          1-D signal, reaches a specialised implementation four to nine times faster. The results
          are bit-identical rather than close: an odd-length median selects one of its inputs
          instead of averaging them, so there is no arithmetic left to round differently. The tests
          assert equality, not a tolerance.
        </p>
        <p>
          That took the groove stage to 2.8 seconds and the whole measurement to the 18 to 23 above.
        </p>
      </section>

      <section className="about-note">
        <h2>What it cannot do yet</h2>
        <p className="about-limits-lead">
          These are the things a demonstration will not show you, so they are written down here
          instead.
        </p>

        <dl className="about-limits">
          <div>
            <dt>The rhythm name is a guess, and often there is not one</dt>
            <dd>
              Naming answers in one of three ways: a name, a short list of suggestions with the
              reason none was chosen, or “unknown”. The model trained for it learned from real
              recordings whose labels nobody has yet checked by ear, and on recordings it had never
              heard it put the uploader’s label among its three suggestions about as often as a
              random guess would. So it only ever suggests, and says how good its suggestions are.
              Comparing the audio with each of the {SEED_TAXONOMY.length} family descriptions does
              no better. Tempo, meter, swing, syncopation and the groove fingerprint are still
              measurements of that recording. Only the name is missing.
            </dd>
          </div>

          <div>
            <dt>Beat tracking can land on the wrong octave</dt>
            <dd>
              A synthetic test written at 96 bpm in 3/4 measured 288 bpm. Three times the true
              tempo is a tracker locking onto subdivisions instead of beats, and nothing downstream
              catches it: the caption, the wheel and the video’s grid all take the number at face
              value.
            </dd>
          </div>

          <div>
            <dt>The video’s cuts sit on a projected grid, not on found beats</dt>
            <dd>
              The renderer needs beat times. The analyser finds them internally but publishes only
              tempo, meter and the offset to the first downbeat, so the grid is arithmetic from
              those three numbers. For a song a model generated at a fixed tempo that is close to
              what was played. For a live recording that drifts it would be wrong, which is why
              every render names the source of its grid rather than keeping it an implementation
              detail.
            </dd>
          </div>

          <div>
            <dt>A measurement describes 30 seconds, not a song</dt>
            <dd>
              A recording that changes groove halfway through is described by whichever half held
              its loudness floor higher. Nothing in the app notices the other half exists.
            </dd>
          </div>

          <div>
            <dt>Nothing in the market is for sale</dt>
            <dd>
              There is no checkout, no payment and no transfer of anything. A price is a number
              attached to a listing. It is there so the publishing flow is complete, not because
              anything can be bought.
            </dd>
          </div>
        </dl>
      </section>

      <p className="about-close">
        <a className="about-link" href="/">
          Open the studio
        </a>
      </p>
    </main>
  );
}
