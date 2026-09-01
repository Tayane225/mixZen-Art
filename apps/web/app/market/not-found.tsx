/**
 * A market address with nothing behind it.
 *
 * Scoped to this segment rather than the whole app: the default 404 is a white
 * page in a dark app, which reads as a crash rather than as a wrong address.
 * The two likely causes are named because they have different remedies.
 */
export default function ListingNotFound() {
  return (
    <main className="listing-page">
      <a className="market-back" href="/market">
        All listings
      </a>

      <div className="market-empty">
        <h2>No listing at this address</h2>
        <p>
          Either nothing was ever published under it, or the market was reset since the link was
          made — publishing writes a new id every time, and an old one does not come back.
        </p>
      </div>
    </main>
  );
}
