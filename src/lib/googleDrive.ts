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

export function formatDailyDriveFolderName(dateInput?: string | Date): string {
  const d = dateInput ? new Date(dateInput) : new Date();
  const validDate = Number.isNaN(d.getTime()) ? new Date() : d;
  const dd = String(validDate.getDate()).padStart(2, '0');
  const mm = String(validDate.getMonth() + 1).padStart(2, '0');
  const yyyy = String(validDate.getFullYear());
  return `${yyyy}-${mm}-${dd}`;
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
  folderId: string;
  folderName: string;
}

const dailyFolderCache = new Map<string, Promise<string>>();

async function resolveOrCreateDailyFolder(
  accessToken: string,
  parentFolderId: string,
  folderName: string
): Promise<string> {
  const safeName = folderName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const safeParent = parentFolderId.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const q = `'${safeParent}' in parents and name = '${safeName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;

  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      q
    )}&fields=files(id,name)&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (searchRes.status === 401) {
    throw new DriveAuthError();
  }
  if (!searchRes.ok) {
    const errText = await searchRes.text().catch(() => '');
    throw new Error(`Gagal memeriksa folder harian Google Drive (${searchRes.status}): ${errText}`);
  }

  const searchData = (await searchRes.json()) as {
    files?: { id: string; name: string }[];
  };
  if (searchData.files && searchData.files.length > 0) {
    return searchData.files[0].id;
  }

  const createRes = await fetch(
    'https://www.googleapis.com/drive/v3/files?fields=id,name&supportsAllDrives=true',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentFolderId],
      }),
    }
  );

  if (createRes.status === 401) {
    throw new DriveAuthError();
  }
  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    throw new Error(`Gagal membuat folder harian Google Drive (${createRes.status}): ${errText}`);
  }

  const created = (await createRes.json()) as { id: string; name: string };
  return created.id;
}

export async function ensureDailyDriveFolder(
  accessToken: string,
  parentFolderId: string,
  dateInput?: string | Date
): Promise<{ folderId: string; folderName: string }> {
  const folderName = formatDailyDriveFolderName(dateInput);
  const cacheKey = `${parentFolderId}::${folderName}`;

  let pending = dailyFolderCache.get(cacheKey);
  if (!pending) {
    pending = resolveOrCreateDailyFolder(accessToken, parentFolderId, folderName).catch((err) => {
      dailyFolderCache.delete(cacheKey);
      throw err;
    });
    dailyFolderCache.set(cacheKey, pending);
  }

  const folderId = await pending;
  return { folderId, folderName };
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

async function performDriveFileUpload(params: {
  accessToken: string;
  blob: Blob;
  fileName: string;
  targetFolderId: string;
  folderName: string;
  description: string;
}): Promise<DriveUploadResult & { notFound?: boolean }> {
  const { accessToken, blob, fileName, targetFolderId, folderName, description } = params;

  const mimeType = blob.type || 'video/webm';
  const metadata = {
    name: fileName,
    mimeType,
    parents: [targetFolderId],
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
    if (res.status === 404) {
      return { id: '', name: '', webViewLink: '', folderId: targetFolderId, folderName, notFound: true };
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
      folderId: targetFolderId,
      folderName,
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
  if (initRes.status === 404) {
    return { id: '', name: '', webViewLink: '', folderId: targetFolderId, folderName, notFound: true };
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
    folderId: targetFolderId,
    folderName,
  };
}

export async function uploadVideoToDrive(params: {
  accessToken: string;
  blob: Blob;
  fileName: string;
  folderId?: string;
  dateInput?: string | Date;
  useDailyFolder?: boolean;
  description?: string;
}): Promise<DriveUploadResult> {
  const {
    accessToken,
    blob,
    fileName,
    folderId = DEFAULT_DRIVE_FOLDER_ID,
    dateInput,
    useDailyFolder = true,
    description = '',
  } = params;

  if (!useDailyFolder) {
    const res = await performDriveFileUpload({
      accessToken,
      blob,
      fileName,
      targetFolderId: folderId,
      folderName: '',
      description,
    });
    if (res.notFound) {
      throw new Error('Folder tujuan Google Drive tidak ditemukan.');
    }
    return res;
  }

  let daily = await ensureDailyDriveFolder(accessToken, folderId, dateInput);
  let res = await performDriveFileUpload({
    accessToken,
    blob,
    fileName,
    targetFolderId: daily.folderId,
    folderName: daily.folderName,
    description,
  });

  // If cached daily folder was deleted manually in Drive, clear cache and recreate once
  if (res.notFound) {
    dailyFolderCache.delete(`${folderId}::${daily.folderName}`);
    daily = await ensureDailyDriveFolder(accessToken, folderId, dateInput);
    res = await performDriveFileUpload({
      accessToken,
      blob,
      fileName,
      targetFolderId: daily.folderId,
      folderName: daily.folderName,
      description,
    });
    if (res.notFound) {
      throw new Error('Folder harian Google Drive tidak ditemukan.');
    }
  }

  return res;
}

export async function uploadPhotoToDrive(params: {
  accessToken: string;
  blob: Blob;
  fileName: string;
  folderId?: string;
  dateInput?: string | Date;
  useDailyFolder?: boolean;
  description?: string;
}): Promise<DriveUploadResult> {
  return uploadVideoToDrive(params);
}

