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
        <h1>Farm Ledger</h1>
        <p className="muted">Record farm expenses and income straight into your Google Sheet.</p>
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
            <div className="brand-name">{book ? book.title : 'Farm Ledger'}</div>
            <div className="brand-sub">{user.email}</div>
          </div>
        </div>
        <Menu
          book={book}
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
          <nav className="bottom-nav" aria-label="Main">
            <button className={tab === 'add' ? 'on' : ''} onClick={() => setTab('add')}>
              <span aria-hidden="true">＋</span>
              Add
            </button>
            <button className={tab === 'entries' ? 'on' : ''} onClick={() => setTab('entries')}>
              <span aria-hidden="true">☰</span>
              Entries
            </button>
            <button className={tab === 'stats' ? 'on' : ''} onClick={() => setTab('stats')}>
              <span aria-hidden="true">▥</span>
              Analytics
            </button>
          </nav>
        </>
      ) : (
        <ConnectSheet user={user} onConnected={handleConnected} onExpired={handleExpired} />
      )}
    </div>
  );
}

function Menu({ book, onChangeSheet, onSignOut }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="menu">
      <button className="icon" aria-label="Menu" onClick={() => setOpen(!open)}>
        ⋮
      </button>
      {open && (
        <div className="menu-list" onClick={() => setOpen(false)}>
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
