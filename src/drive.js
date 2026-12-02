// Uploading bill photos and PDFs to the bills folder in Google Drive.
import { getToken } from './google.js';

const MAX_BYTES = 5 * 1024 * 1024; // simple uploads are limited to 5 MB
const MAX_SIDE = 1600; // photos are shrunk to this many pixels on the long side

// Phone photos are often 4-8 MB. Shrinking to 1600 px JPEG keeps bills readable at ~200-400 KB.
export async function prepareBill(file) {
  if (file.type === 'application/pdf') {
    if (file.size > MAX_BYTES) throw new Error('This PDF is larger than 5 MB. Try a smaller scan or a photo instead.');
    return { blob: file, ext: 'pdf', type: 'application/pdf' };
  }
  if (!file.type.startsWith('image/')) throw new Error('Attach a photo or a PDF.');

  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (blob) return { blob, ext: 'jpg', type: 'image/jpeg' };
  } catch {
    /* fall back to the original file below */
  }
  if (file.size > MAX_BYTES) throw new Error('This photo is too large to upload. Try taking it again.');
  return { blob: file, ext: (file.name.split('.').pop() || 'jpg').toLowerCase(), type: file.type };
}

// Returns { id, link }. The file inherits the folder's sharing, so everyone
// the folder is shared with can open the link.
export async function uploadBill(folderId, prepared, name, description) {
  const boundary = `farmledger${Date.now().toString(36)}`;
  const metadata = { name: `${name}.${prepared.ext}`, parents: [folderId], description };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    `--${boundary}\r\nContent-Type: ${prepared.type}\r\n\r\n`,
    prepared.blob,
    `\r\n--${boundary}--`,
  ]);

  const token = getToken();
  let res;
  try {
    res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
        body,
      },
    );
  } catch {
    const err = new Error("You're offline. The bill will upload when you're back online.");
    err.offline = true;
    throw err;
  }
  if (!res.ok) {
    const err = new Error(
      res.status === 401
        ? 'Your Google sign-in has expired. Sign in again to continue.'
        : res.status === 403 || res.status === 404
          ? "The bill couldn't be saved to the bills folder. Remove the bill and attach it again to re-choose the folder."
          : `The bill upload failed (${res.status}). Try again.`,
    );
    err.status = res.status;
    err.folderProblem = res.status === 403 || res.status === 404;
    throw err;
  }
  const file = await res.json();
  return { id: file.id, link: file.webViewLink || `https://drive.google.com/file/d/${file.id}/view` };
}

// "2026-12-02 Irrigation - Sri Lakshmi Agro" -> safe for a file name
export function billFileName({ date, category, vendor }) {
  return [date, category, vendor && `- ${vendor}`]
    .filter(Boolean)
    .join(' ')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .slice(0, 120);
}
