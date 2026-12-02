import { useState } from 'react';
import { getSavedUser, hasValidToken, missingConfig, signIn, signOut } from './google.js';
import ConnectSheet from './ConnectSheet.jsx';
import EntryForm from './EntryForm.jsx';
import EntriesView from './EntriesView.jsx';
import { sheetUrl } from './sheets.js';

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
  const [user, setUser] = useState(() => (hasValidToken() ? getSavedUser() : null));
  const [book, setBook] = useState(loadBook);
  const [signingIn, setSigningIn] = useState(false);
  const [tab, setTab] = useState('add');
  const [error, setError] = useState('');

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

  function handleSignOut() {
    signOut();
    setUser(null);
  }

  // The access token lasts about an hour; when it runs out we ask again.
  function handleExpired() {
    setUser(null);
  }

  if (!user) {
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
          {/* Both screens stay mounted so a half-filled form isn't lost when switching. */}
          <div hidden={tab !== 'add'}>
            <EntryForm book={book} user={user} onExpired={handleExpired} />
          </div>
          <div hidden={tab !== 'entries'}>
            <EntriesView book={book} active={tab === 'entries'} />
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
