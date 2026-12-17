export const DEFAULT_DRIVE_FOLDER_ID = '1fuOZTS7YVrGIunh0sTowWyy5TSiHpIxQ';
export const DEFAULT_DRIVE_FOLDER_URL =
  'https://drive.google.com/drive/folders/1fuOZTS7YVrGIunh0sTowWyy5TSiHpIxQ';

export function formatOrderVideoFileName(
  orderNumber: string,
  dateInput?: string | Date
): string {
  const d = dateInput ? new Date(dateInput) : new Date();
  const validDate = Number.isNaN(d.getTime()) ? new Date() : d;
  const dd = String(validDate.getDate()).padStart(2, '0');
  const mm = String(validDate.getMonth() + 1).padStart(2, '0');
  const yyyy = String(validDate.getFullYear());
  return `${orderNumber} (${dd}/${mm}/${yyyy}).webm`;
}

export class DriveAuthError extends Error {
  constructor(message = 'Sesi Google Drive berakhir. Silakan hubungkan ulang akun Google.') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

export interface DriveUploadResult {
  id: string;
  name: string;
  webViewLink: string;
}

export async function verifyDriveAccess(
  accessToken: string
): Promise<{ ok: boolean; reason?: 'insufficient_scope' | 'unauthorized'; email?: string }> {
  try {
    const res = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)',
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      }
    );
    if (res.status === 401) {
      return { ok: false, reason: 'unauthorized' };
    }
    if (res.status === 403) {
      return { ok: false, reason: 'insufficient_scope' };
    }
    if (!res.ok) {
      return { ok: true };
    }
    const data = (await res.json()) as { user?: { emailAddress?: string } };
    return { ok: true, email: data.user?.emailAddress };
  } catch {
    // Allow login to proceed if network probe temporarily fails
    return { ok: true };
  }
}

export async function uploadVideoToDrive(params: {
  accessToken: string;
  blob: Blob;
  fileName: string;
  folderId?: string;
  description?: string;
}): Promise<DriveUploadResult> {
  const {
    accessToken,
    blob,
    fileName,
    folderId = DEFAULT_DRIVE_FOLDER_ID,
    description = '',
  } = params;

  const mimeType = blob.type || 'video/webm';
  const metadata = {
    name: fileName,
    mimeType,
    parents: [folderId],
    description,
  };

  // Use multipart for <= 4.5MB and resumable for larger recordings
  if (blob.size <= 4.5 * 1024 * 1024) {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', blob, fileName);

    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink&supportsAllDrives=true',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: form,
      }
    );

    if (res.status === 401) {
      throw new DriveAuthError();
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gagal mengunggah ke Google Drive (${res.status}): ${errText}`);
    }
    const data = (await res.json()) as { id: string; name: string; webViewLink?: string };
    return {
      id: data.id,
      name: data.name,
      webViewLink: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`,
    };
  }

  // Resumable upload for larger videos
  const initRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink&supportsAllDrives=true',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(blob.size),
      },
      body: JSON.stringify(metadata),
    }
  );

  if (initRes.status === 401) {
    throw new DriveAuthError();
  }
  if (!initRes.ok) {
    const errText = await initRes.text().catch(() => '');
    throw new Error(`Gagal memulai upload Google Drive (${initRes.status}): ${errText}`);
  }

  const uploadUrl = initRes.headers.get('Location');
  if (!uploadUrl) {
    throw new Error('Lokasi upload resumable Google Drive tidak ditemukan.');
  }

  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': mimeType,
    },
    body: blob,
  });

  if (putRes.status === 401) {
    throw new DriveAuthError();
  }
  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => '');
    throw new Error(`Gagal menyelesaikan upload video ke Google Drive (${putRes.status}): ${errText}`);
  }

  const data = (await putRes.json()) as { id: string; name: string; webViewLink?: string };
  return {
    id: data.id,
    name: data.name,
    webViewLink: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`,
  };
}
