import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import {
  decryptJson,
  encryptJson,
  WRONG_PASSWORD_MESSAGE,
} from '../lib/cryptoBox';
import {
  DATABASE_DISPLAY_NAME,
  db,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import type { LocalGalleryAsset, ThemeMode, WallpaperId } from '../types/desktop';

export interface EncryptionProfileRecord {
  ownerId: string;
  enabled: boolean;
  saltBase64?: string;
  iterations?: number;
  verifierIv?: string;
  verifierCiphertext?: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface CloudDesktopSettings {
  ownerId: string;
  theme: ThemeMode;
  wallpaper: WallpaperId;
  databaseLabel: string;
  iconCoordsJson?: string;
  appearanceJson?: string;
  encrypted?: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export type CloudDesktopSettingsLoadResult =
  | { status: 'missing' }
  | { status: 'ok'; settings: CloudDesktopSettings }
  | { status: 'locked'; error: string };

export interface CloudPaintAssetRecord {
  id: string;
  ownerId: string;
  title: string;
  description: string;
  category: string;
  width: number;
  height: number;
  sizeBytes: number;
  payloadJson: string;
  encrypted?: boolean;
  locked?: boolean;
  decryptError?: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface CloudNoteRecord {
  id: string;
  ownerId: string;
  title: string;
  body: string;
  category: string;
  encrypted?: boolean;
  locked?: boolean;
  decryptError?: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface CloudBackupRecord {
  id: string;
  ownerId: string;
  appKind: string;
  title: string;
  payloadJson: string;
  sizeBytes: number;
  encrypted?: boolean;
  locked?: boolean;
  decryptError?: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `doc_${Date.now().toString(36)}`;
}

function utf8Bytes(str: string): number {
  return new TextEncoder().encode(str).length;
}

// --- Per-User Encryption Profile ---

export async function loadEncryptionProfile(
  uid: string
): Promise<EncryptionProfileRecord | null> {
  const path = `users/${uid}/encryption/profile`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'encryption', 'profile'));
    if (!snap.exists()) return null;
    return snap.data() as EncryptionProfileRecord;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveEncryptionProfile(
  uid: string,
  input:
    | { enabled: false }
    | {
        enabled: true;
        saltBase64: string;
        iterations: number;
        verifierIv: string;
        verifierCiphertext: string;
      }
): Promise<EncryptionProfileRecord> {
  const path = `users/${uid}/encryption/profile`;
  const ref = doc(db, 'users', uid, 'encryption', 'profile');

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      if (input.enabled) {
        await updateDoc(ref, {
          enabled: true,
          saltBase64: input.saltBase64,
          iterations: input.iterations,
          verifierIv: input.verifierIv,
          verifierCiphertext: input.verifierCiphertext,
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          enabled: false,
          saltBase64: deleteField(),
          iterations: deleteField(),
          verifierIv: deleteField(),
          verifierCiphertext: deleteField(),
          updatedAt: serverTimestamp(),
        });
      }
    } else if (input.enabled) {
      await setDoc(ref, {
        ownerId: uid,
        enabled: true,
        saltBase64: input.saltBase64,
        iterations: input.iterations,
        verifierIv: input.verifierIv,
        verifierCiphertext: input.verifierCiphertext,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: uid,
        enabled: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return {
      ownerId: uid,
      ...input,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// --- Desktop Settings ---

interface SettingsPayload {
  theme: ThemeMode;
  wallpaper: WallpaperId;
  iconCoordsJson?: string;
  appearanceJson?: string;
}

export async function loadCloudDesktopSettings(
  uid: string,
  cryptoKey: CryptoKey | null = null
): Promise<CloudDesktopSettingsLoadResult> {
  const path = `users/${uid}/settings/desktop`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'settings', 'desktop'));
    if (!snap.exists()) return { status: 'missing' };
    const data = snap.data() as Record<string, unknown>;
    const ownerId = typeof data.ownerId === 'string' ? data.ownerId : uid;
    const databaseLabel =
      typeof data.databaseLabel === 'string' ? data.databaseLabel : DATABASE_DISPLAY_NAME;
    const createdAt = (data.createdAt as Timestamp | null) ?? null;
    const updatedAt = (data.updatedAt as Timestamp | null) ?? null;

    if (data.encrypted === true) {
      const iv = typeof data.iv === 'string' ? data.iv : '';
      const ciphertext = typeof data.ciphertext === 'string' ? data.ciphertext : '';
      if (!cryptoKey || !iv || !ciphertext) {
        return { status: 'locked', error: WRONG_PASSWORD_MESSAGE };
      }
      const decrypted = await decryptJson<SettingsPayload>(cryptoKey, iv, ciphertext);
      if (!decrypted.ok) {
        return { status: 'locked', error: decrypted.error };
      }
      const payload = decrypted.data;
      return {
        status: 'ok',
        settings: {
          ownerId,
          databaseLabel,
          theme: payload.theme === 'light' ? 'light' : 'dark',
          wallpaper: payload.wallpaper,
          iconCoordsJson: payload.iconCoordsJson,
          appearanceJson: payload.appearanceJson,
          encrypted: true,
          createdAt,
          updatedAt,
        },
      };
    }

    return {
      status: 'ok',
      settings: {
        ownerId,
        databaseLabel,
        theme: data.theme === 'light' ? 'light' : 'dark',
        wallpaper: (typeof data.wallpaper === 'string' ? data.wallpaper : 'horizon') as WallpaperId,
        iconCoordsJson: typeof data.iconCoordsJson === 'string' ? data.iconCoordsJson : undefined,
        appearanceJson: typeof data.appearanceJson === 'string' ? data.appearanceJson : undefined,
        encrypted: false,
        createdAt,
        updatedAt,
      },
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudDesktopSettings(
  uid: string,
  input: SettingsPayload,
  cryptoKey: CryptoKey | null = null
): Promise<void> {
  const path = `users/${uid}/settings/desktop`;
  const ref = doc(db, 'users', uid, 'settings', 'desktop');
  const iconCoordsJson = input.iconCoordsJson ? input.iconCoordsJson.slice(0, 16000) : undefined;
  const appearanceJson = input.appearanceJson ? input.appearanceJson.slice(0, 16000) : undefined;
  const databaseLabel = DATABASE_DISPLAY_NAME.slice(0, 64);

  try {
    const existing = await getDoc(ref);

    if (cryptoKey) {
      const inner: SettingsPayload = {
        theme: input.theme,
        wallpaper: input.wallpaper,
        ...(iconCoordsJson !== undefined ? { iconCoordsJson } : {}),
        ...(appearanceJson !== undefined ? { appearanceJson } : {}),
      };
      const envelope = await encryptJson(cryptoKey, inner);
      if (utf8Bytes(envelope.ciphertext) > 120000) {
        throw new Error('As preferências criptografadas excedem o limite de 120 KB.');
      }

      if (existing.exists()) {
        await updateDoc(ref, {
          encrypted: true,
          iv: envelope.iv,
          ciphertext: envelope.ciphertext,
          databaseLabel,
          theme: deleteField(),
          wallpaper: deleteField(),
          iconCoordsJson: deleteField(),
          appearanceJson: deleteField(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          ownerId: uid,
          encrypted: true,
          iv: envelope.iv,
          ciphertext: envelope.ciphertext,
          databaseLabel,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      return;
    }

    if (existing.exists()) {
      const updatePayload: Record<string, unknown> = {
        theme: input.theme,
        wallpaper: input.wallpaper,
        databaseLabel,
        encrypted: deleteField(),
        iv: deleteField(),
        ciphertext: deleteField(),
        updatedAt: serverTimestamp(),
      };
      if (iconCoordsJson !== undefined) updatePayload.iconCoordsJson = iconCoordsJson;
      if (appearanceJson !== undefined) updatePayload.appearanceJson = appearanceJson;
      await updateDoc(ref, updatePayload);
    } else {
      const createPayload: Record<string, unknown> = {
        ownerId: uid,
        theme: input.theme,
        wallpaper: input.wallpaper,
        databaseLabel,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (iconCoordsJson !== undefined) createPayload.iconCoordsJson = iconCoordsJson;
      if (appearanceJson !== undefined) createPayload.appearanceJson = appearanceJson;
      await setDoc(ref, createPayload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// --- Paint Assets ---

interface PaintPayload {
  title: string;
  description: string;
  category: string;
  width: number;
  height: number;
  payloadJson: string;
}

export async function listCloudPaintAssets(
  uid: string,
  cryptoKey: CryptoKey | null = null
): Promise<CloudPaintAssetRecord[]> {
  const path = `users/${uid}/paintAssets`;
  try {
    const q = query(
      collection(db, 'users', uid, 'paintAssets'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    const records: CloudPaintAssetRecord[] = [];

    for (const d of snap.docs) {
      const data = d.data() as Record<string, unknown>;
      const ownerId = typeof data.ownerId === 'string' ? data.ownerId : uid;
      const sizeBytes = typeof data.sizeBytes === 'number' ? data.sizeBytes : 0;
      const createdAt = (data.createdAt as Timestamp | null) ?? null;
      const updatedAt = (data.updatedAt as Timestamp | null) ?? null;

      if (data.encrypted === true) {
        const iv = typeof data.iv === 'string' ? data.iv : '';
        const ciphertext = typeof data.ciphertext === 'string' ? data.ciphertext : '';
        if (!cryptoKey || !iv || !ciphertext) {
          records.push({
            id: d.id,
            ownerId,
            title: 'Desenho protegido',
            description: WRONG_PASSWORD_MESSAGE,
            category: 'bloqueado',
            width: 0,
            height: 0,
            sizeBytes,
            payloadJson: '',
            encrypted: true,
            locked: true,
            decryptError: WRONG_PASSWORD_MESSAGE,
            createdAt,
            updatedAt,
          });
          continue;
        }
        const decrypted = await decryptJson<PaintPayload>(cryptoKey, iv, ciphertext);
        if (!decrypted.ok) {
          records.push({
            id: d.id,
            ownerId,
            title: 'Desenho protegido',
            description: decrypted.error,
            category: 'bloqueado',
            width: 0,
            height: 0,
            sizeBytes,
            payloadJson: '',
            encrypted: true,
            locked: true,
            decryptError: decrypted.error,
            createdAt,
            updatedAt,
          });
          continue;
        }
        records.push({
          id: d.id,
          ownerId,
          ...decrypted.data,
          sizeBytes,
          encrypted: true,
          locked: false,
          createdAt,
          updatedAt,
        });
      } else {
        records.push({
          id: d.id,
          ownerId,
          title: typeof data.title === 'string' ? data.title : 'Desenho',
          description: typeof data.description === 'string' ? data.description : '',
          category: typeof data.category === 'string' ? data.category : 'geral',
          width: typeof data.width === 'number' ? data.width : 800,
          height: typeof data.height === 'number' ? data.height : 540,
          sizeBytes,
          payloadJson: typeof data.payloadJson === 'string' ? data.payloadJson : '',
          encrypted: false,
          locked: false,
          createdAt,
          updatedAt,
        });
      }
    }

    return records.sort((a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudPaintAsset(
  uid: string,
  asset: LocalGalleryAsset,
  cryptoKey: CryptoKey | null = null
): Promise<CloudPaintAssetRecord> {
  const safeId = sanitizeId(asset.id);
  const path = `users/${uid}/paintAssets/${safeId}`;
  const ref = doc(db, 'users', uid, 'paintAssets', safeId);

  const rawBytes = utf8Bytes(asset.payloadJson);
  if (rawBytes > (cryptoKey ? 520000 : 700000)) {
    throw new Error(
      cryptoKey
        ? 'O desenho excede o limite de 520 KB para salvamento criptografado no Firestore.'
        : 'O desenho excede o limite de 700 KB para salvamento no Firestore.'
    );
  }

  const payloadJson = asset.payloadJson;
  const title = (asset.title.trim() || 'Desenho').slice(0, 120);
  const description = (asset.description || '').slice(0, 300);
  const category = (asset.category.trim() || 'geral').slice(0, 40);
  const width = Math.max(16, Math.min(8192, Math.round(asset.width || 800)));
  const height = Math.max(16, Math.min(8192, Math.round(asset.height || 540)));

  try {
    const existing = await getDoc(ref);

    if (cryptoKey) {
      const inner: PaintPayload = { title, description, category, width, height, payloadJson };
      const envelope = await encryptJson(cryptoKey, inner);
      const cipherBytes = utf8Bytes(envelope.ciphertext);
      if (cipherBytes > 750000) {
        throw new Error('O desenho criptografado excede o limite de 750 KB do Firestore.');
      }
      const sizeBytes = Math.min(750000, cipherBytes);
      if (existing.exists()) {
        await updateDoc(ref, {
          encrypted: true,
          iv: envelope.iv,
          ciphertext: envelope.ciphertext,
          sizeBytes,
          title: deleteField(),
          description: deleteField(),
          category: deleteField(),
          width: deleteField(),
          height: deleteField(),
          payloadJson: deleteField(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          ownerId: uid,
          encrypted: true,
          iv: envelope.iv,
          ciphertext: envelope.ciphertext,
          sizeBytes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      return {
        id: safeId,
        ownerId: uid,
        title,
        description,
        category,
        width,
        height,
        sizeBytes,
        payloadJson,
        encrypted: true,
        locked: false,
      };
    }

    const sizeBytes = Math.min(750000, rawBytes);
    if (existing.exists()) {
      await updateDoc(ref, {
        title,
        description,
        category,
        width,
        height,
        sizeBytes,
        payloadJson,
        encrypted: deleteField(),
        iv: deleteField(),
        ciphertext: deleteField(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: uid,
        title,
        description,
        category,
        width,
        height,
        sizeBytes,
        payloadJson,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return {
      id: safeId,
      ownerId: uid,
      title,
      description,
      category,
      width,
      height,
      sizeBytes,
      payloadJson,
      encrypted: false,
      locked: false,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCloudPaintAsset(uid: string, assetId: string): Promise<void> {
  const safeId = sanitizeId(assetId);
  const path = `users/${uid}/paintAssets/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'paintAssets', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// --- Cloud Notes ---

interface NotePayload {
  title: string;
  body: string;
  category: string;
}

export async function listCloudNotes(
  uid: string,
  cryptoKey: CryptoKey | null = null
): Promise<CloudNoteRecord[]> {
  const path = `users/${uid}/cloudNotes`;
  try {
    const q = query(
      collection(db, 'users', uid, 'cloudNotes'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    const records: CloudNoteRecord[] = [];

    for (const d of snap.docs) {
      const data = d.data() as Record<string, unknown>;
      const ownerId = typeof data.ownerId === 'string' ? data.ownerId : uid;
      const createdAt = (data.createdAt as Timestamp | null) ?? null;
      const updatedAt = (data.updatedAt as Timestamp | null) ?? null;

      if (data.encrypted === true) {
        const iv = typeof data.iv === 'string' ? data.iv : '';
        const ciphertext = typeof data.ciphertext === 'string' ? data.ciphertext : '';
        if (!cryptoKey || !iv || !ciphertext) {
          records.push({
            id: d.id,
            ownerId,
            title: 'Nota protegida',
            body: '',
            category: 'bloqueado',
            encrypted: true,
            locked: true,
            decryptError: WRONG_PASSWORD_MESSAGE,
            createdAt,
            updatedAt,
          });
          continue;
        }
        const decrypted = await decryptJson<NotePayload>(cryptoKey, iv, ciphertext);
        if (!decrypted.ok) {
          records.push({
            id: d.id,
            ownerId,
            title: 'Nota protegida',
            body: '',
            category: 'bloqueado',
            encrypted: true,
            locked: true,
            decryptError: decrypted.error,
            createdAt,
            updatedAt,
          });
          continue;
        }
        records.push({
          id: d.id,
          ownerId,
          ...decrypted.data,
          encrypted: true,
          locked: false,
          createdAt,
          updatedAt,
        });
      } else {
        records.push({
          id: d.id,
          ownerId,
          title: typeof data.title === 'string' ? data.title : 'Nota',
          body: typeof data.body === 'string' ? data.body : '',
          category: typeof data.category === 'string' ? data.category : 'geral',
          encrypted: false,
          locked: false,
          createdAt,
          updatedAt,
        });
      }
    }

    return records.sort((a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudNote(
  uid: string,
  input: { id?: string; title: string; body: string; category: string },
  cryptoKey: CryptoKey | null = null
): Promise<CloudNoteRecord> {
  const safeId = sanitizeId(input.id || `note_${Date.now().toString(36)}`);
  const path = `users/${uid}/cloudNotes/${safeId}`;
  const ref = doc(db, 'users', uid, 'cloudNotes', safeId);
  const title = (input.title.trim() || 'Nota sem título').slice(0, 160);
  const body = (input.body || '').slice(0, 200000);
  const category = (input.category.trim() || 'geral').slice(0, 40);

  try {
    const existing = await getDoc(ref);

    if (cryptoKey) {
      const inner: NotePayload = { title, body, category };
      const envelope = await encryptJson(cryptoKey, inner);
      if (utf8Bytes(envelope.ciphertext) > 320000) {
        throw new Error('A nota criptografada excede o limite de 320 KB.');
      }
      if (existing.exists()) {
        await updateDoc(ref, {
          encrypted: true,
          iv: envelope.iv,
          ciphertext: envelope.ciphertext,
          title: deleteField(),
          body: deleteField(),
          category: deleteField(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          ownerId: uid,
          encrypted: true,
          iv: envelope.iv,
          ciphertext: envelope.ciphertext,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      return { id: safeId, ownerId: uid, title, body, category, encrypted: true, locked: false };
    }

    if (existing.exists()) {
      await updateDoc(ref, {
        title,
        body,
        category,
        encrypted: deleteField(),
        iv: deleteField(),
        ciphertext: deleteField(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: uid,
        title,
        body,
        category,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return { id: safeId, ownerId: uid, title, body, category, encrypted: false, locked: false };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCloudNote(uid: string, noteId: string): Promise<void> {
  const safeId = sanitizeId(noteId);
  const path = `users/${uid}/cloudNotes/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'cloudNotes', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// --- Cloud Backups (Generic Desktop App Snapshots) ---

interface BackupPayload {
  appKind: string;
  title: string;
  payloadJson: string;
}

export async function listCloudBackups(
  uid: string,
  cryptoKey: CryptoKey | null = null
): Promise<CloudBackupRecord[]> {
  const path = `users/${uid}/cloudBackups`;
  try {
    const q = query(
      collection(db, 'users', uid, 'cloudBackups'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    const records: CloudBackupRecord[] = [];

    for (const d of snap.docs) {
      const data = d.data() as Record<string, unknown>;
      const ownerId = typeof data.ownerId === 'string' ? data.ownerId : uid;
      const sizeBytes = typeof data.sizeBytes === 'number' ? data.sizeBytes : 0;
      const createdAt = (data.createdAt as Timestamp | null) ?? null;
      const updatedAt = (data.updatedAt as Timestamp | null) ?? null;

      if (data.encrypted === true) {
        const iv = typeof data.iv === 'string' ? data.iv : '';
        const ciphertext = typeof data.ciphertext === 'string' ? data.ciphertext : '';
        if (!cryptoKey || !iv || !ciphertext) {
          records.push({
            id: d.id,
            ownerId,
            appKind: 'criptografado',
            title: 'Backup protegido',
            payloadJson: '',
            sizeBytes,
            encrypted: true,
            locked: true,
            decryptError: WRONG_PASSWORD_MESSAGE,
            createdAt,
            updatedAt,
          });
          continue;
        }
        const decrypted = await decryptJson<BackupPayload>(cryptoKey, iv, ciphertext);
        if (!decrypted.ok) {
          records.push({
            id: d.id,
            ownerId,
            appKind: 'criptografado',
            title: 'Backup protegido',
            payloadJson: '',
            sizeBytes,
            encrypted: true,
            locked: true,
            decryptError: decrypted.error,
            createdAt,
            updatedAt,
          });
          continue;
        }
        records.push({
          id: d.id,
          ownerId,
          ...decrypted.data,
          sizeBytes,
          encrypted: true,
          locked: false,
          createdAt,
          updatedAt,
        });
      } else {
        records.push({
          id: d.id,
          ownerId,
          appKind: typeof data.appKind === 'string' ? data.appKind : 'desktop',
          title: typeof data.title === 'string' ? data.title : 'Backup',
          payloadJson: typeof data.payloadJson === 'string' ? data.payloadJson : '',
          sizeBytes,
          encrypted: false,
          locked: false,
          createdAt,
          updatedAt,
        });
      }
    }

    return records.sort((a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudBackup(
  uid: string,
  input: { id?: string; appKind: string; title: string; payloadJson: string },
  cryptoKey: CryptoKey | null = null
): Promise<CloudBackupRecord> {
  const safeId = sanitizeId(input.id || `bkp_${Date.now().toString(36)}`);
  const path = `users/${uid}/cloudBackups/${safeId}`;
  const ref = doc(db, 'users', uid, 'cloudBackups', safeId);

  const rawBytes = utf8Bytes(input.payloadJson);
  if (rawBytes > (cryptoKey ? 520000 : 700000)) {
    throw new Error(
      cryptoKey
        ? 'O backup excede o limite de 520 KB para salvamento criptografado no Firestore.'
        : 'O backup excede o limite de 700 KB por documento no Firestore.'
    );
  }

  const appKind = (input.appKind.trim() || 'desktop').slice(0, 40);
  const title = (input.title.trim() || 'Backup Desktop').slice(0, 140);
  const payloadJson = input.payloadJson;

  try {
    const existing = await getDoc(ref);

    if (cryptoKey) {
      const inner: BackupPayload = { appKind, title, payloadJson };
      const envelope = await encryptJson(cryptoKey, inner);
      const cipherBytes = utf8Bytes(envelope.ciphertext);
      if (cipherBytes > 750000) {
        throw new Error('O backup criptografado excede o limite de 750 KB do Firestore.');
      }
      const sizeBytes = Math.min(750000, cipherBytes);
      if (existing.exists()) {
        await updateDoc(ref, {
          encrypted: true,
          iv: envelope.iv,
          ciphertext: envelope.ciphertext,
          sizeBytes,
          appKind: deleteField(),
          title: deleteField(),
          payloadJson: deleteField(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          ownerId: uid,
          encrypted: true,
          iv: envelope.iv,
          ciphertext: envelope.ciphertext,
          sizeBytes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      return {
        id: safeId,
        ownerId: uid,
        appKind,
        title,
        payloadJson,
        sizeBytes,
        encrypted: true,
        locked: false,
      };
    }

    const sizeBytes = Math.min(750000, rawBytes);
    if (existing.exists()) {
      await updateDoc(ref, {
        appKind,
        title,
        payloadJson,
        sizeBytes,
        encrypted: deleteField(),
        iv: deleteField(),
        ciphertext: deleteField(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: uid,
        appKind,
        title,
        payloadJson,
        sizeBytes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return {
      id: safeId,
      ownerId: uid,
      appKind,
      title,
      payloadJson,
      sizeBytes,
      encrypted: false,
      locked: false,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCloudBackup(uid: string, backupId: string): Promise<void> {
  const safeId = sanitizeId(backupId);
  const path = `users/${uid}/cloudBackups/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'cloudBackups', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// Re-encrypt any existing plaintext docs when a user upgrades to encryption later
export async function encryptExistingPlaintextRecords(
  uid: string,
  cryptoKey: CryptoKey
): Promise<number> {
  let count = 0;
  const settingsRes = await loadCloudDesktopSettings(uid, cryptoKey);
  if (settingsRes.status === 'ok' && !settingsRes.settings.encrypted) {
    await saveCloudDesktopSettings(
      uid,
      {
        theme: settingsRes.settings.theme,
        wallpaper: settingsRes.settings.wallpaper,
        iconCoordsJson: settingsRes.settings.iconCoordsJson,
        appearanceJson: settingsRes.settings.appearanceJson,
      },
      cryptoKey
    );
    count++;
  }

  const [notes, backups, paints] = await Promise.all([
    listCloudNotes(uid, cryptoKey),
    listCloudBackups(uid, cryptoKey),
    listCloudPaintAssets(uid, cryptoKey),
  ]);

  for (const n of notes) {
    if (!n.encrypted && !n.locked) {
      await saveCloudNote(uid, { id: n.id, title: n.title, body: n.body, category: n.category }, cryptoKey);
      count++;
    }
  }
  for (const b of backups) {
    if (!b.encrypted && !b.locked) {
      await saveCloudBackup(
        uid,
        { id: b.id, appKind: b.appKind, title: b.title, payloadJson: b.payloadJson },
        cryptoKey
      );
      count++;
    }
  }
  for (const p of paints) {
    if (!p.encrypted && !p.locked) {
      await saveCloudPaintAsset(
        uid,
        {
          id: p.id,
          title: p.title,
          description: p.description,
          category: p.category,
          width: p.width,
          height: p.height,
          sizeBytes: p.sizeBytes,
          payloadJson: p.payloadJson,
          dataUrl: '',
          updatedAt: p.updatedAt?.toMillis?.() ?? Date.now(),
        },
        cryptoKey
      );
      count++;
    }
  }

  return count;
}
