import { useEffect, useState } from 'react';
import { pickBillsFolder, signIn } from './google.js';
import { setMetaValue } from './sheets.js';
import { cache, discardOp, getStatus, keys, retryOp, subscribe, syncNow } from './sync.js';

function timeAgo(iso) {
  if (!iso) return '';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default function SyncBar({ book, onSignedIn }) {
  const [s, setS] = useState(getStatus);
  const [, tick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => subscribe(setS), []);
  // Keeps "2 min ago" up to date.
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  async function handleSignIn() {
    setMessage('');
    setBusy(true);
    try {
      const user = await signIn();
      onSignedIn?.(user);
      await syncNow(book.id);
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRetry(op) {
    setMessage('');
    try {
      if (op.error.folderProblem) {
        // The bills folder can't be reached: choose it again, then retry.
        const meta = (await cache.get(keys.meta(book.id))) || {};
        const picked = await pickBillsFolder(meta.bills_folder_id);
        if (!picked) return;
        localStorage.setItem(`farmledger.folder.${picked.id}`, '1');
        if (picked.id !== meta.bills_folder_id) {
          await setMetaValue(book.id, 'bills_folder_id', picked.id);
          await setMetaValue(book.id, 'bills_folder_name', picked.name);
          await cache.set(keys.meta(book.id), { ...meta, bills_folder_id: picked.id, bills_folder_name: picked.name });
        }
        await retryOp(book.id, op.id, { folderId: picked.id });
      } else {
        await retryOp(book.id, op.id, { force: op.error.conflict });
      }
      await syncNow(book.id);
    } catch (e) {
      setMessage(e.message);
    }
  }

  async function handleDiscard(op) {
    const warning =
      op.kind === 'add'
        ? `Discard "${op.label}"? It was never saved to the sheet, so it will be gone.`
        : `Discard your change ("${op.label}")? The sheet keeps its current version.`;
    if (window.confirm(warning)) await discardOp(book.id, op.id);
  }

  let tone = 'ok';
  let text;
  let action = null;
  if (s.syncing) {
    tone = 'busy';
    text = s.pending ? `Syncing ${plural(s.pending, 'change')}…` : 'Checking for updates…';
  } else if (s.offline) {
    tone = 'offline';
    text = s.pending
      ? `Offline · ${plural(s.pending, 'change')} saved on this phone, waiting to sync`
      : 'Offline · showing the copy saved on this phone';
  } else if (s.needsSignIn) {
    tone = 'warn';
    text = s.pending ? `Sign in to sync ${plural(s.pending, 'change')}` : 'Sign in to see the latest from the sheet';
    action = (
      <button onClick={handleSignIn} disabled={busy}>
        {busy ? 'Waiting for Google…' : 'Sign in'}
      </button>
    );
  } else if (s.pending) {
    tone = 'warn';
    text = `${plural(s.pending, 'change')} waiting to sync${s.lastError ? ` · ${s.lastError}` : ''}`;
    action = <button onClick={() => syncNow(book.id)}>Sync now</button>;
  } else {
    text = s.lastSync ? `All synced · ${timeAgo(s.lastSync)}` : 'Connected to your sheet';
    action = (
      <button className="quiet" onClick={() => syncNow(book.id)}>
        Refresh
      </button>
    );
  }

  return (
    <div className={`syncbar ${tone}`} role="status">
      <div className="syncbar-row">
        <span className="dot" aria-hidden="true" />
        <span className="syncbar-text">{text}</span>
        {action}
      </div>
      {s.failed.map((op) => (
        <div className="syncbar-failed" key={op.id}>
          <div>
            <strong>Not synced: {op.label}</strong>
            <div>{op.error.message}</div>
          </div>
          <div className="row">
            <button onClick={() => handleRetry(op)}>
              {op.error.folderProblem ? 'Choose folder and retry' : op.error.conflict ? 'Keep my change' : 'Retry'}
            </button>
            <button onClick={() => handleDiscard(op)}>{op.error.conflict ? 'Keep theirs' : 'Discard'}</button>
          </div>
        </div>
      ))}
      {message && <div className="syncbar-failed">{message}</div>}
    </div>
  );
}
