import { useState } from 'react';
import { NeedsSignIn, confirmSheetInPicker } from './google.js';
import { addListValues, inspectSheet, readLists, setUpBlankSheet, sheetIdFromLink } from './sheets.js';

export default function ConnectSheet({ user, onConnected, onExpired }) {
  const [link, setLink] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleConnect(e) {
    e.preventDefault();
    setError('');
    const id = sheetIdFromLink(link);
    if (!id) {
      setError("That doesn't look like a Google Sheets link. Copy it from your browser's address bar.");
      return;
    }

    setBusy(true);
    try {
      setStatus('Confirm the sheet in the Google window…');
      const picked = await confirmSheetInPicker(id);
      if (!picked) {
        setStatus('');
        setError('No sheet was selected. Click Connect and choose your sheet, then click Select.');
        return;
      }

      setStatus('Checking the sheet…');
      const sheet = await inspectSheet(picked.id);

      if (sheet.status === 'foreign') {
        throw new Error(
          'This sheet already has other data in it, so the app will not change it. Use a blank Google Sheet instead.',
        );
      }
      if (sheet.status === 'newer') {
        throw new Error('This sheet was set up by a newer version of Farm Ledger. Update the app, then try again.');
      }
      if (sheet.status === 'blank') {
        setStatus('Setting up the tabs and headers…');
        await setUpBlankSheet(picked.id, sheet.tabs, user);
      } else {
        // An existing Farm Ledger sheet, e.g. one a friend shared. Add this person to "Paid by".
        const lists = await readLists(picked.id);
        const people = (lists.person || []).map((p) => p.value.toLowerCase());
        if (user.name && !people.includes(user.name.toLowerCase())) {
          await addListValues(picked.id, [{ list: 'person', value: user.name }]);
        }
      }

      onConnected({ id: picked.id, title: sheet.title, connectedAt: new Date().toISOString() });
    } catch (err) {
      if (err instanceof NeedsSignIn || err.status === 401) onExpired();
      setError(err.message);
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="screen">
      <h1>Connect your farm sheet</h1>
      <p className="muted">
        Paste the link to your Google Sheet. If it's blank, the app sets up the tabs for you. If a friend shared a
        Farm Ledger sheet with you, paste that link.
      </p>
      <form onSubmit={handleConnect} className="stack">
        <label className="field">
          <span>Sheet link</span>
          <input
            type="url"
            inputMode="url"
            placeholder="https://docs.google.com/spreadsheets/d/…/edit"
            value={link}
            onChange={(e) => {
              setLink(e.target.value);
              setError('');
            }}
            disabled={busy}
          />
        </label>
        <button className="primary wide" disabled={busy || !link.trim()}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>
      </form>
      {status && <p className="status">{status}</p>}
      {error && <p className="error">{error}</p>}
      <div className="hint">
        <strong>What happens next:</strong> a Google window opens with your sheet already chosen. Click{' '}
        <strong>Select</strong>. That one click lets the app use this sheet, and nothing else in your Drive.
      </div>
    </main>
  );
}
