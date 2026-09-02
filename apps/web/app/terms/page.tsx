import type { Metadata } from 'next';

/**
 * The terms, all of them.
 *
 * Written for this app rather than adapted from a template, because a
 * template's terms describe a company and there is no company here to
 * describe. Every claim below restates something the code does, so the way to
 * audit this page is to read the code — most of it is one route or one module.
 */

export const metadata: Metadata = {
  title: 'Terms · mixZen Art',
  description:
    'What this project is, why nothing in the market is for sale, and who owns a generated track.',
};

export default function Terms() {
  return (
    <main className="legal">
      <header className="legal-head">
        <span className="eyebrow data">The agreement, such as it is</span>
        <h1>Terms</h1>
        <p className="legal-lead">
          mixZen Art is a final-year university project, assessed by a live demonstration. It is not
          a company or a service, and these terms are short because there is little for terms to
          govern.
        </p>
      </header>

      <section className="legal-section">
        <h2>What you are using</h2>
        <p>
          A student project running on one machine. It comes with no support, no uptime and no
          warranty, and after the assessment it may change or stop existing. Use it as what it is: a
          demonstration.
        </p>
      </section>

      <section className="legal-section">
        <h2>Nothing in the market is for sale</h2>
        <p>
          There is no checkout and no payment processing anywhere in the app. A price on a listing
          is a number the maker typed when publishing: it completes the flow and buys nothing.
        </p>
        <p>
          There are also no accounts, so a listing cannot be edited or deleted through the app:
          nothing records whose it is. Publish only what you are content to leave up.
        </p>
      </section>

      <section className="legal-section">
        <h2>Who owns a generated track</h2>
        <p>
          Every track here is the output of ACE-Step, a music generation model, and who owns a
          model&rsquo;s output is a question the law has not settled. This page does not pretend
          otherwise: the project grants no rights to generated music, because it has none to grant.
          Treat a track as something to listen to, not as something cleared for use elsewhere.
        </p>
      </section>

      <section className="legal-section">
        <h2>What you upload</h2>
        <p>
          Upload a recording only if you have the right to have it analysed. The app measures its
          rhythm and keeps the measurements; it does not check licences, so the person uploading is
          the one who can.
        </p>
        <p>
          What happens to an upload after that, and everything else the app does with data, is on
          the <a href="/privacy">privacy page</a>.
        </p>
      </section>
    </main>
  );
}
