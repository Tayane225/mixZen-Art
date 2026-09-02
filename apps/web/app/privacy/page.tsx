import type { Metadata } from 'next';

/**
 * What happens to data, checked against the code rather than promised.
 *
 * The claims here are audits, not policy: no cookie is set anywhere in this
 * app, no analytics script is loaded, and the only two requests that leave the
 * machine are named below with the modules that make them. If a future change
 * adds a third, this page is the other file that change has to touch.
 */

export const metadata: Metadata = {
  title: 'Privacy · mixZen Art',
  description:
    'What stays on this machine, and the two things that leave it: generation text to a Hugging Face Space, and a font request to Google.',
};

export default function Privacy() {
  return (
    <main className="legal">
      <header className="legal-head">
        <span className="eyebrow data">What leaves this machine</span>
        <h1>Privacy</h1>
        <p className="legal-lead">
          The short version: the app collects nothing about you. That is not restraint. A
          university project with no accounts has nothing to collect with.
        </p>
      </header>

      <section className="legal-section">
        <h2>No accounts, no cookies, no analytics</h2>
        <p>
          There is nothing to sign up for, the app sets no cookies, and no analytics or tracking
          script runs on any page. Nothing you do here is recorded against you, because there is no
          you the app knows about.
        </p>
      </section>

      <section className="legal-section">
        <h2>Uploaded audio stays here</h2>
        <p>
          A recording you upload goes to the analyser, a process on the same machine as the app,
          reachable only from it. So that the same file measures instantly the second time, the
          analyser keeps a local cache keyed on a hash of the audio&rsquo;s bytes; the hash and the
          rhythm measurements are what it stores. The audio is not sent anywhere else.
        </p>
      </section>

      <section className="legal-section">
        <h2>Generating a song sends text to Hugging Face</h2>
        <p>
          This is the one thing the app sends off the machine. Generation posts the caption and any
          lyrics you typed to ACE-Step running on a Hugging Face Space, because that is where the
          model runs, and the finished track comes back from the same Space. Hugging Face handles
          that text under its own terms, so do not put anything in a lyric you would not send to a
          third party.
        </p>
      </section>

      <section className="legal-section">
        <h2>Fonts come from Google</h2>
        <p>
          The pages load their three typefaces from Google Fonts, so your browser makes a request to
          Google&rsquo;s servers and Google sees it, as it does on most of the web. It is the only
          other request a page here causes.
        </p>
      </section>

      <section className="legal-section">
        <h2>Publishing is public on purpose</h2>
        <p>
          A listing (its title, the name you chose to publish under, the price and the audio) is
          copied into the app&rsquo;s own folders and shown to anyone who opens the market on this
          instance. That is what publishing is for. Nothing else about you travels with it.
        </p>
      </section>
    </main>
  );
}
