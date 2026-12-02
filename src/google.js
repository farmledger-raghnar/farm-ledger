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

(function restoreToken() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null');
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

// Must be called from a button click: Google opens a popup.
export async function signIn() {
  await loadScript('https://accounts.google.com/gsi/client');
  const saved = getSavedUser();

  const response = await new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPES,
      login_hint: saved?.email,
      callback: resolve,
      error_callback: (err) =>
        reject(
          new Error(
            err?.type === 'popup_closed'
              ? 'The Google window was closed before sign-in finished.'
              : err?.type === 'popup_failed_to_open'
                ? 'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.'
                : 'Google sign-in did not finish. Try again.',
          ),
        ),
    });
    client.requestAccessToken({ prompt: '' });
  });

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
  sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ token, expiry: tokenExpiry }));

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

export function signOut() {
  if (token && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(token, () => {});
  }
  token = null;
  tokenExpiry = 0;
  sessionStorage.removeItem(TOKEN_KEY);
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
