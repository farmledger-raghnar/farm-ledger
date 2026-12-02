import { useEffect, useState } from 'react';
import { getSavedUser, hasValidToken, missingConfig, onTokenRenewed, prepareSignIn, renewOnTap, signIn, signOut } from './google.js';
import ConnectSheet from './ConnectSheet.jsx';
import EntryForm from './EntryForm.jsx';
import EntriesView from './EntriesView.jsx';
import AnalyticsView from './AnalyticsView.jsx';
import SyncBar from './SyncBar.jsx';
import { sheetUrl } from './sheets.js';
import { getOutbox, markNeedsSignIn, syncNow } from './sync.js';

const SYNC_EVERY_MS = 5 * 60 * 1000;

// Bottom navigation: filled icon for the open tab, outlined for the others.
const TABS = [
  {
    id: 'add',
    label: 'Add',
    filled: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm5 11h-4v4h-2v-4H7v-2h4V7h2v4h4v2z',
    outline: 'M13 7h-2v4H7v2h4v4h2v-4h4v-2h-4V7zm-1-5a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16z',
  },
  {
    id: 'entries',
    label: 'Entries',
    filled: 'M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM9 17H7v-2h2v2zm0-4H7v-2h2v2zm0-4H7V7h2v2zm8 8h-6v-2h6v2zm0-4h-6v-2h6v2zm0-4h-6V7h6v2z',
    outline: 'M19 5v14H5V5h14m0-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM11 7h6v2h-6V7zm0 4h6v2h-6v-2zm0 4h6v2h-6v-2zM7 7h2v2H7V7zm0 4h2v2H7v-2zm0 4h2v2H7v-2z',
  },
  {
    id: 'stats',
    label: 'Analytics',
    filled: 'M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM9 17H7v-7h2v7zm4 0h-2V7h2v10zm4 0h-2v-4h2v4z',
    outline: 'M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 16H5V5h14v14zM7 10h2v7H7v-7zm4-3h2v10h-2V7zm4 6h2v4h-2v-4z',
  },
];

const BOOK_KEY = 'farmledger.book';

function loadBook() {
  try {
    return JSON.parse(localStorage.getItem(BOOK_KEY) || 'null');
  } catch {
    return null;
  }
}

export default function App() {
  const missing = missingConfig();
  // Someone who has signed in before can open the app offline; the sign-in is
  // only renewed when the app next talks to Google.
  const [user, setUser] = useState(getSavedUser);
  const [book, setBook] = useState(loadBook);
  const [signingIn, setSigningIn] = useState(false);
  const [tab, setTab] = useState('add');
  const [error, setError] = useState('');
  const compactNav = useCompactOnScroll();

  // Google's sign-in script is loaded early, and an expired sign-in is renewed
  // by the next tap on a button.
  useEffect(() => {
    prepareSignIn();
    window.addEventListener('online', prepareSignIn);
    const stop = renewOnTap();
    return () => {
      stop();
      window.removeEventListener('online', prepareSignIn);
    };
  }, []);

  // Sync on opening, on coming back online, when the app is brought back to
  // the screen, and every 5 minutes while it's open.
  useEffect(() => {
    if (!book) return undefined;
    const run = () => syncNow(book.id);
    const onVisible = () => document.visibilityState === 'visible' && run();
    run();
    const stopRenewed = onTokenRenewed(run);
    window.addEventListener('online', run);
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(() => document.visibilityState === 'visible' && run(), SYNC_EVERY_MS);
    return () => {
      stopRenewed();
      window.removeEventListener('online', run);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, [book]);

  if (missing.length) return <MissingConfig missing={missing} />;

  async function handleSignIn() {
    setError('');
    setSigningIn(true);
    try {
      setUser(await signIn());
    } catch (e) {
      setError(e.message);
    } finally {
      setSigningIn(false);
    }
  }

  function handleConnected(newBook) {
    localStorage.setItem(BOOK_KEY, JSON.stringify(newBook));
    setBook(newBook);
  }

  function handleChangeSheet() {
    localStorage.removeItem(BOOK_KEY);
    setBook(null);
  }

  async function handleSignOut() {
    const waiting = book ? (await getOutbox(book.id)).length : 0;
    if (
      waiting &&
      !window.confirm(
        `${waiting} change${waiting === 1 ? " hasn't" : "s haven't"} synced yet. They stay on this device and sync after the next sign-in. Sign out anyway?`,
      )
    )
      return;
    signOut();
    setUser(null);
  }

  // The access token lasts about an hour. When it runs out the app keeps
  // working from this device and the sync bar offers to sign in again.
  function handleExpired() {
    markNeedsSignIn();
  }

  // Connecting a sheet needs Google, so it needs a current sign-in.
  if (!user || (!book && !hasValidToken())) {
    const saved = getSavedUser();
    return (
      <main className="screen center">
        <Logo />
        <h1 className="app-name">RUVO</h1>
        <p className="tagline">Every rupee has a record</p>
        <p className="muted">Farm expenses, income and bills, straight into your Google Sheet.</p>
        <button className="primary wide" onClick={handleSignIn} disabled={signingIn}>
          {signingIn ? 'Waiting for Google…' : saved ? `Continue as ${saved.name}` : 'Sign in with Google'}
        </button>
        {error && <p className="error">{error}</p>}
        <p className="fineprint">Your data stays in your own Google Sheet. The app only sees the sheet you choose.</p>
      </main>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <Logo small />
          <div>
            <div className="brand-name">RUVO</div>
            {book && <div className="brand-sub">{book.title}</div>}
          </div>
        </div>
        <Menu
          book={book}
          email={user.email}
          onChangeSheet={handleChangeSheet}
          onSignOut={handleSignOut}
        />
      </header>
      {book ? (
        <>
          <SyncBar book={book} onSignedIn={setUser} />
          {/* Both screens stay mounted so a half-filled form isn't lost when switching. */}
          <div hidden={tab !== 'add'}>
            <EntryForm book={book} user={user} onExpired={handleExpired} />
          </div>
          <div hidden={tab !== 'entries'}>
            <EntriesView book={book} active={tab === 'entries'} />
          </div>
          <div hidden={tab !== 'stats'}>
            <AnalyticsView book={book} active={tab === 'stats'} />
          </div>
          <nav className={compactNav ? 'bottom-nav compact' : 'bottom-nav'} aria-label="Main">
            {TABS.map((t) => (
              <button key={t.id} className={tab === t.id ? 'on' : ''} aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
                <span className="pill" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <path d={tab === t.id ? t.filled : t.outline} />
                  </svg>
                </span>
                <span className="tab-label">{t.label}</span>
              </button>
            ))}
          </nav>
        </>
      ) : (
        <ConnectSheet user={user} onConnected={handleConnected} onExpired={handleExpired} />
      )}
    </div>
  );
}

function Menu({ book, email, onChangeSheet, onSignOut }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="menu">
      <button className="icon" aria-label="Menu" onClick={() => setOpen(!open)}>
        ⋮
      </button>
      {open && (
        <div className="menu-list" onClick={() => setOpen(false)}>
          {email && (
            <div className="menu-account">
              Signed in as
              <span>{email}</span>
            </div>
          )}
          {book && (
            <a href={sheetUrl(book.id)} target="_blank" rel="noreferrer">
              Open sheet in Google Sheets
            </a>
          )}
          {book && <button onClick={onChangeSheet}>Use a different sheet</button>}
          <button onClick={onSignOut}>Sign out</button>
        </div>
      )}
    </div>
  );
}

// The floating tab bar gets smaller while you scroll down through a list and
// grows back as soon as you scroll up, so more of the screen shows content.
function useCompactOnScroll() {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      if (Math.abs(y - last) < 6) return;
      setCompact(y > 40 && y > last);
      last = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  return compact;
}

function Logo({ small }) {
  return <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className={small ? 'logo small' : 'logo'} />;
}

function MissingConfig({ missing }) {
  return (
    <main className="screen">
      <h1>One more setup step</h1>
      <p>
        Open the file <code>.env</code> in the <code>farm-ledger</code> folder and paste these values from your
        notepad:
      </p>
      <ul>
        {missing.map((m) => (
          <li key={m}>
            <code>{m}</code>
          </li>
        ))}
      </ul>
      <p className="muted">Save the file, then stop and restart the app so it picks up the values.</p>
    </main>
  );
}
