import Link from "next/link";
import styles from "./page.module.css";

export default function Home() {
  return (
    <div className={styles.page} id="top">
      <a className={styles.skipLink} href="#main">Skip to content</a>

      <header className={styles.header}>
        <a className={styles.brand} href="#top" aria-label="StitchTrack home">
          <span className={styles.brandMark} aria-hidden="true">st.</span>
          StitchTrack
        </a>
        <nav aria-label="Main navigation" className={styles.navigation}>
          <a href="#vision">Our vision</a>
          <a href="#about">About</a>
          <Link href="/auth/login">Sign in</Link>
        </nav>
      </header>

      <main id="main" tabIndex={-1}>
        <section className={styles.hero} aria-labelledby="hero-heading">
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}>Made for the craft. Built around you.</p>
            <h1 id="hero-heading">Every detail,<br />beautifully <span>together.</span></h1>
            <p className={styles.intro}>
              Your craft deserves room to flourish. We’re building a simpler way
              to bring your tailoring work together, from the first measurement
              to the final fitting.
            </p>
            <Link className={styles.primaryLink} href="/auth/signup">
              Create an account <span aria-hidden="true">↗</span>
            </Link>
            <p className={styles.availability}>In development · A little care in every stitch.</p>
          </div>

          <div className={styles.artwork} aria-hidden="true">
            <div className={styles.pattern}>
              <div className={styles.patternSeam} />
              <span className={styles.patternLabel}>A thoughtful fit.</span>
              <span className={styles.patternNote}>From first idea to final stitch</span>
            </div>
            <span className={styles.artworkCaption}>The details make the difference.</span>
          </div>
        </section>

        <section className={styles.vision} id="vision" aria-labelledby="vision-heading">
          <div className={styles.sectionHeading}>
            <p className={styles.eyebrow}>Our vision</p>
            <h2 id="vision-heading">More space for what you do best.</h2>
            <p>A thoughtful home for the details behind every garment.</p>
          </div>
          <div className={styles.cards}>
            <article className={styles.card}>
              <span className={styles.cardNumber} aria-hidden="true">01 /</span>
              <h3>Keep the details close</h3>
              <p>Our aim is to bring customer measurements, fabric references, and clothing orders into one organized place.</p>
            </article>
            <article className={styles.card}>
              <span className={styles.cardNumber} aria-hidden="true">02 /</span>
              <h3>Stay on the same page</h3>
              <p>We’re designing a clearer way for tailors and clients to review agreements and keep track of changes.</p>
            </article>
            <article className={styles.card}>
              <span className={styles.cardNumber} aria-hidden="true">03 /</span>
              <h3>See the work ahead</h3>
              <p>From fittings to delivery commitments, our goal is to make the next step easier to follow.</p>
            </article>
          </div>
        </section>

        <section className={styles.about} id="about" aria-labelledby="about-heading">
          <p className={styles.eyebrow}>About StitchTrack</p>
          <h2 id="about-heading">Care for the craft.<br />Clarity for the business.</h2>
          <p>
            Built with independent tailors and small fashion studios in Nigeria
            in mind. StitchTrack is in development. Try account registration in this portfolio
            demonstration; order management is not available yet.
          </p>
        </section>
      </main>

      <footer className={styles.footer}>
        <p>StitchTrack <span>· Thoughtfully tailored.</span></p>
        <a href="#top">Back to top <span aria-hidden="true">↑</span></a>
      </footer>
    </div>
  );
}
