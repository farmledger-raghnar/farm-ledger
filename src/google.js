// Google sign-in (Google Identity Services) and the Google Picker.
// The app asks only for "drive.file": access to files the user picks in the Picker
// or that the app itself creates. Nothing else in the user's Drive is visible to it.

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();
const API_KEY = import.meta.env.VITE_GOOGLE_API_KEY?.trim();
const APP_ID = import.meta.env.VITE_GOOGLE_PROJECT_NUMBER?.trim();

const DRIVE_FILE = 'https://www.googleapis.com/auth/drive.file';
const SCOPES = `${DRIVE_FILE} openid email profile`;

const TOKEN_KEY = 'farmledger.token';
const USER_KEY = 'farmledger.user';

export function missingConfig() {
  const missing = [];
  if (!CLIENT_ID) missing.push('VITE_GOOGLE_CLIENT_ID');
  if (!API_KEY) missing.push('VITE_GOOGLE_API_KEY');
  if (!APP_ID) missing.push('VITE_GOOGLE_PROJECT_NUMBER');
  return missing;
}

const scripts = {};
function loadScript(src) {
  if (!scripts[src]) {
    scripts[src] = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.async = true;
      el.onload = resolve;
      el.onerror = () => {
        delete scripts[src];
        reject(new Error('Could not reach Google. Check your internet connection.'));
      };
      document.head.appendChild(el);
    });
  }
  return scripts[src];
}

// ---- Access token -------------------------------------------------------

let token = null;
let tokenExpiry = 0;

// Kept on this device (not just this tab) until it runs out after about an
// hour, so closing and reopening the app doesn't ask for a sign-in.
(function restoreToken() {
  try {
    const old = sessionStorage.getItem(TOKEN_KEY); // where earlier versions kept it
    if (old && !localStorage.getItem(TOKEN_KEY)) localStorage.setItem(TOKEN_KEY, old);
    sessionStorage.removeItem(TOKEN_KEY);
    const saved = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
    if (saved && saved.expiry > Date.now()) {
      token = saved.token;
      tokenExpiry = saved.expiry;
    }
  } catch {
    /* ignore */
  }
})();

export function hasValidToken() {
  return Boolean(token) && Date.now() < tokenExpiry;
}

export class NeedsSignIn extends Error {
  constructor() {
    super('Your Google sign-in has expired. Sign in again to continue.');
    this.name = 'NeedsSignIn';
  }
}

export function getToken() {
  if (!hasValidToken()) throw new NeedsSignIn();
  return token;
}

export function getSavedUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || 'null');
  } catch {
    return null;
  }
}

// ---- Getting a new token ---------------------------------------------------

// Google opens a small window for this, and browsers only allow that straight
// after a tap. Someone who has said yes before isn't asked anything: the
// window closes by itself. Their password is only needed if they've signed out
// of Google on this device.
let tokenClient = null;
let waiting = null; // {resolve, reject} for the request in progress
let inflight = null;
const renewListeners = new Set();

function errorText(err) {
  return err?.type === 'popup_closed'
    ? 'The Google window was closed before sign-in finished.'
    : err?.type === 'popup_failed_to_open'
      ? 'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.'
      : 'Google sign-in did not finish. Try again.';
}

async function getTokenClient() {
  if (tokenClient) return tokenClient;
  await loadScript('https://accounts.google.com/gsi/client');
  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: CLIENT_ID,
    scope: SCOPES,
    login_hint: getSavedUser()?.email,
    callback: (response) => waiting?.resolve(response),
    error_callback: (err) => waiting?.reject(new Error(errorText(err))),
  });
  return tokenClient;
}

// Loads Google's sign-in script early, so a later tap can open the window at once.
export function prepareSignIn() {
  if (!missingConfig().length && navigator.onLine) getTokenClient().catch(() => {});
}

function storeToken(response) {
  if (response.error) {
    throw new Error(
      response.error === 'access_denied'
        ? 'Access was not allowed. The app needs permission to work with the sheet you choose.'
        : response.error_description || response.error,
    );
  }
  if (!window.google.accounts.oauth2.hasGrantedAllScopes(response, DRIVE_FILE)) {
    throw new Error(
      'The Google Drive permission was not ticked. Sign in again and tick the box that lets Farm Ledger use the files you choose.',
    );
  }
  token = response.access_token;
  tokenExpiry = Date.now() + (Number(response.expires_in) - 60) * 1000;
  localStorage.setItem(TOKEN_KEY, JSON.stringify({ token, expiry: tokenExpiry }));
}

function requestToken(client) {
  if (!inflight) {
    inflight = new Promise((resolve, reject) => {
      waiting = { resolve, reject };
      // If Google never answers (window blocked or left open), stop waiting.
      setTimeout(() => reject(new Error('Google sign-in did not finish. Try again.')), 120000);
      client.requestAccessToken({ prompt: '' });
    })
      .then(storeToken)
      .finally(() => {
        inflight = null;
        waiting = null;
      });
  }
  return inflight;
}

// Must be called from a button click.
export async function signIn() {
  const saved = getSavedUser();
  await requestToken(await getTokenClient());
  renewListeners.forEach((fn) => fn());

  const info = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => (r.ok ? r.json() : {}));
  const user = {
    email: info.email || saved?.email || '',
    name: info.given_name || info.name || (info.email || '').split('@')[0] || 'Me',
    picture: info.picture || '',
  };
  localStorage.setItem(USER_KEY, JSON.stringify(user));
  return user;
}

// Called after a token is renewed, e.g. to sync what was waiting.
export function onTokenRenewed(fn) {
  renewListeners.add(fn);
  return () => renewListeners.delete(fn);
}

// When the sign-in has run out (or is about to), the next tap on any button
// quietly renews it, so the "Sign in" button is rarely needed.
const RENEW_BEFORE_MS = 5 * 60 * 1000;
export function renewOnTap() {
  const onTap = (e) => {
    if (!e.target.closest?.('button, a, [role="button"]')) return;
    if (inflight || !tokenClient || !getSavedUser() || !navigator.onLine) return;
    if (token && Date.now() < tokenExpiry - RENEW_BEFORE_MS) return;
    requestToken(tokenClient).then(
      () => renewListeners.forEach((fn) => fn()),
      () => {}, // the sync bar still offers "Sign in"
    );
  };
  document.addEventListener('click', onTap, true);
  return () => document.removeEventListener('click', onTap, true);
}

export function signOut() {
  if (token && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(token, () => {});
  }
  token = null;
  tokenExpiry = 0;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

// ---- Picker -------------------------------------------------------------

// Picking a file or folder in Google's Picker is what grants the app access to it.
// Resolves to {id, name, url} or null if the user cancels.
async function openPicker(makeView, title) {
  const oauthToken = getToken();
  await loadScript('https://apis.google.com/js/api.js');
  await new Promise((resolve) => window.gapi.load('picker', resolve));
  const { picker } = window.google;

  return new Promise((resolve) => {
    new picker.PickerBuilder()
      .addView(makeView(picker))
      .enableFeature(picker.Feature.SUPPORT_DRIVES)
      .setOAuthToken(oauthToken)
      .setDeveloperKey(API_KEY)
      .setAppId(APP_ID)
      .setTitle(title)
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED) {
          const doc = data.docs[0];
          resolve({ id: doc.id, name: doc.name, url: doc.url });
        } else if (data.action === picker.Action.CANCEL) {
          resolve(null);
        }
      })
      .build()
      .setVisible(true);
  });
}

// The pasted sheet is shown pre-selected.
export function confirmSheetInPicker(sheetId) {
  return openPicker((picker) => {
    const view = new picker.DocsView(picker.ViewId.SPREADSHEETS)
      .setMode(picker.DocsViewMode.LIST)
      .setIncludeFolders(false);
    if (sheetId) view.setFileIds(sheetId);
    return view;
  }, 'Select your Farm Ledger sheet, then click Select');
}

// For the bills folder. If someone already chose it for this sheet, it is shown
// pre-selected; otherwise the user browses to it (e.g. Farm > Farm bills).
export function pickBillsFolder(folderId) {
  return openPicker((picker) => {
    const view = new picker.DocsView(picker.ViewId.FOLDERS)
      .setSelectFolderEnabled(true)
      .setIncludeFolders(true)
      .setMimeTypes('application/vnd.google-apps.folder')
      .setMode(picker.DocsViewMode.LIST);
    if (folderId) view.setFileIds(folderId);
    return view;
  }, folderId ? 'Select the Farm bills folder, then click Select' : 'Choose the folder for bills (e.g. Farm bills), then click Select');
}
