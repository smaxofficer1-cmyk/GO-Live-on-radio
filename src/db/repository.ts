import crypto from 'crypto';
import { and, asc, desc, eq, gt, ilike, or } from 'drizzle-orm';
import type { HostedStation, StationProfile } from '../types/studio.ts';
import { phonesMatch } from '../utils/authLogic.ts';
import type { StudioWorkspaceSnapshot } from '../utils/stationPersistenceLogic.ts';
import { db, isSqlDatabaseConfigured } from './index.ts';
import {
  hostedMediaChunksTable,
  hostedStationsTable,
  stationLogosTable,
  studioWorkspacesTable,
  users,
  userSessions,
} from './schema.ts';

export interface DbUserRecord {
  id: string; // Maps to users.uid
  firebaseUid?: string | null;
  name: string;
  email: string;
  phone: string;
  passwordSalt: string;
  passwordHash: string;
  createdAt: string;
}

function mapRowToDbUser(row: typeof users.$inferSelect): DbUserRecord {
  return {
    id: row.uid,
    firebaseUid: row.firebaseUid,
    name: row.name,
    email: row.email,
    phone: row.phone,
    passwordSalt: row.passwordSalt,
    passwordHash: row.passwordHash,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export async function findDbUserByEmail(email: string): Promise<DbUserRecord | null> {
  if (!isSqlDatabaseConfigured()) return null;
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) return null;
  try {
    const rows = await db
      .select()
      .from(users)
      .where(ilike(users.email, cleanEmail))
      .limit(1);
    return rows[0] ? mapRowToDbUser(rows[0]) : null;
  } catch (error) {
    console.error('Database query failed (findDbUserByEmail):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function findDbUserByPhone(rawPhone: string): Promise<DbUserRecord | null> {
  if (!isSqlDatabaseConfigured()) return null;
  try {
    const allUsers = await db.select().from(users);
    const match = allUsers.find((u) => phonesMatch(u.phone, rawPhone));
    return match ? mapRowToDbUser(match) : null;
  } catch (error) {
    console.error('Database query failed (findDbUserByPhone):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function findDbUserByUid(uid: string): Promise<DbUserRecord | null> {
  if (!isSqlDatabaseConfigured()) return null;
  const cleanUid = uid.trim();
  if (!cleanUid) return null;
  try {
    const rows = await db
      .select()
      .from(users)
      .where(or(eq(users.uid, cleanUid), eq(users.firebaseUid, cleanUid)))
      .limit(1);
    return rows[0] ? mapRowToDbUser(rows[0]) : null;
  } catch (error) {
    console.error('Database query failed (findDbUserByUid):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function countAllDbUsers(): Promise<number> {
  if (!isSqlDatabaseConfigured()) return 0;
  try {
    const rows = await db.select({ uid: users.uid }).from(users);
    return rows.length;
  } catch (error) {
    console.error('Database query failed (countAllDbUsers):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function createDbUser(input: {
  uid: string;
  firebaseUid?: string | null;
  name: string;
  email: string;
  phone: string;
  passwordSalt: string;
  passwordHash: string;
}): Promise<DbUserRecord> {
  if (!isSqlDatabaseConfigured()) {
    throw new Error('SQL database is not configured.');
  }
  try {
    const inserted = await db
      .insert(users)
      .values({
        uid: input.uid,
        firebaseUid: input.firebaseUid ?? null,
        name: input.name,
        email: input.email.trim().toLowerCase(),
        phone: input.phone,
        passwordSalt: input.passwordSalt,
        passwordHash: input.passwordHash,
      })
      .onConflictDoUpdate({
        target: users.email,
        set: {
          name: input.name,
          phone: input.phone,
          ...(input.firebaseUid ? { firebaseUid: input.firebaseUid } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();
    return mapRowToDbUser(inserted[0]);
  } catch (error) {
    console.error('Database query failed (createDbUser):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function linkDbUserFirebaseUid(
  uid: string,
  firebaseUid: string,
  updatedName?: string
): Promise<DbUserRecord | null> {
  if (!isSqlDatabaseConfigured() || !uid || !firebaseUid) return null;
  try {
    const rows = await db
      .update(users)
      .set({
        firebaseUid,
        ...(updatedName ? { name: updatedName } : {}),
        updatedAt: new Date(),
      })
      .where(eq(users.uid, uid))
      .returning();
    return rows[0] ? mapRowToDbUser(rows[0]) : null;
  } catch (error) {
    console.error('Database query failed (linkDbUserFirebaseUid):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function createDbSession(userUid: string, ttlDays = 30): Promise<string> {
  const rawToken = `glr_${crypto.randomBytes(32).toString('hex')}`;
  if (!isSqlDatabaseConfigured()) return rawToken;
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
  try {
    await db.insert(userSessions).values({
      tokenHash,
      userUid,
      expiresAt,
    });
    return rawToken;
  } catch (error) {
    console.error('Database query failed (createDbSession):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function findDbUserBySessionToken(rawToken: string): Promise<DbUserRecord | null> {
  if (!isSqlDatabaseConfigured() || !rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  try {
    const rows = await db
      .select({ user: users })
      .from(userSessions)
      .innerJoin(users, eq(userSessions.userUid, users.uid))
      .where(and(eq(userSessions.tokenHash, tokenHash), gt(userSessions.expiresAt, new Date())))
      .limit(1);
    return rows[0]?.user ? mapRowToDbUser(rows[0].user) : null;
  } catch (error) {
    console.error('Database query failed (findDbUserBySessionToken):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function deleteDbSession(rawToken: string): Promise<void> {
  if (!isSqlDatabaseConfigured() || !rawToken) return;
  const tokenHash = hashSessionToken(rawToken);
  try {
    await db.delete(userSessions).where(eq(userSessions.tokenHash, tokenHash));
  } catch (error) {
    console.error('Database query failed (deleteDbSession):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function listDbHostedStations(): Promise<HostedStation[]> {
  if (!isSqlDatabaseConfigured()) return [];
  try {
    const rows = await db
      .select()
      .from(hostedStationsTable)
      .orderBy(desc(hostedStationsTable.createdAt));
    return rows.map((r) => r.stationJson);
  } catch (error) {
    console.error('Database query failed (listDbHostedStations):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function upsertDbHostedStation(station: HostedStation): Promise<void> {
  if (!isSqlDatabaseConfigured()) return;
  try {
    let validOwnerUid: string | null = null;
    if (station.ownerUserId) {
      const ownerRow = await db
        .select({ uid: users.uid })
        .from(users)
        .where(eq(users.uid, station.ownerUserId))
        .limit(1);
      validOwnerUid = ownerRow[0]?.uid ?? null;
    }

    await db
      .insert(hostedStationsTable)
      .values({
        id: station.id,
        slug: station.slug,
        ownerUid: validOwnerUid,
        ownerLabel: station.ownerLabel || '',
        name: station.name,
        tagline: station.tagline || '',
        genre: station.genre || '',
        stationJson: station,
        createdAt: station.createdAt ? new Date(station.createdAt) : new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: hostedStationsTable.id,
        set: {
          slug: station.slug,
          ownerUid: validOwnerUid,
          ownerLabel: station.ownerLabel || '',
          name: station.name,
          tagline: station.tagline || '',
          genre: station.genre || '',
          stationJson: station,
          updatedAt: new Date(),
        },
      });
  } catch (error) {
    console.error('Database query failed (upsertDbHostedStation):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function deleteDbHostedStation(stationId: string): Promise<void> {
  if (!isSqlDatabaseConfigured()) return;
  try {
    await db.delete(hostedStationsTable).where(eq(hostedStationsTable.id, stationId));
  } catch (error) {
    console.error('Database query failed (deleteDbHostedStation):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function getDbStudioWorkspace(
  ownerUid: string
): Promise<StudioWorkspaceSnapshot | null> {
  if (!isSqlDatabaseConfigured() || !ownerUid) return null;
  try {
    const rows = await db
      .select()
      .from(studioWorkspacesTable)
      .where(eq(studioWorkspacesTable.ownerUid, ownerUid))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      ownerUid: row.ownerUid,
      activeStationId: row.activeStationId,
      workspaceMode: row.workspaceMode === 'station' ? 'station' : 'live',
      stations: Array.isArray(row.stationsJson) ? row.stationsJson : [],
      updatedAt:
        row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    };
  } catch (error) {
    console.error('Database query failed (getDbStudioWorkspace):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function upsertDbStudioWorkspace(
  snapshot: StudioWorkspaceSnapshot
): Promise<StudioWorkspaceSnapshot> {
  if (!isSqlDatabaseConfigured()) return snapshot;
  try {
    const updatedDate = snapshot.updatedAt ? new Date(snapshot.updatedAt) : new Date();
    const validUpdatedAt = Number.isNaN(updatedDate.getTime()) ? new Date() : updatedDate;

    await db
      .insert(studioWorkspacesTable)
      .values({
        ownerUid: snapshot.ownerUid,
        activeStationId: snapshot.activeStationId,
        workspaceMode: snapshot.workspaceMode,
        stationsJson: snapshot.stations as StationProfile[],
        updatedAt: validUpdatedAt,
      })
      .onConflictDoUpdate({
        target: studioWorkspacesTable.ownerUid,
        set: {
          activeStationId: snapshot.activeStationId,
          workspaceMode: snapshot.workspaceMode,
          stationsJson: snapshot.stations as StationProfile[],
          updatedAt: validUpdatedAt,
        },
      });
    return snapshot;
  } catch (error) {
    console.error('Database query failed (upsertDbStudioWorkspace):', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

const DB_MEDIA_CHUNK_BYTES = 768 * 1024;

export async function saveDbHostedAudioBuffer(input: {
  stationId: string;
  trackId: string;
  fileName: string;
  mimeType: string;
  data: Buffer;
}): Promise<boolean> {
  if (!isSqlDatabaseConfigured() || !input.trackId || !input.stationId || input.data.length === 0) {
    return false;
  }
  try {
    await db.transaction(async (tx) => {
      await tx
        .delete(hostedMediaChunksTable)
        .where(
          and(
            eq(hostedMediaChunksTable.stationId, input.stationId),
            eq(hostedMediaChunksTable.trackId, input.trackId)
          )
        );

      let chunkIndex = 0;
      for (let offset = 0; offset < input.data.length; offset += DB_MEDIA_CHUNK_BYTES) {
        const slice = input.data.subarray(offset, offset + DB_MEDIA_CHUNK_BYTES);
        await tx.insert(hostedMediaChunksTable).values({
          stationId: input.stationId,
          trackId: input.trackId,
          chunkIndex,
          dataBase64: slice.toString('base64'),
          fileName: input.fileName,
          mimeType: input.mimeType || 'audio/mpeg',
          sizeBytes: slice.length,
        });
        chunkIndex += 1;
      }
    });
    return true;
  } catch (error) {
    console.error('Database query failed (saveDbHostedAudioBuffer):', error);
    return false;
  }
}

export async function getDbHostedAudioBuffer(
  trackId: string
): Promise<{ data: Buffer; fileName: string; mimeType: string } | null> {
  if (!isSqlDatabaseConfigured() || !trackId) return null;
  try {
    const rows = await db
      .select()
      .from(hostedMediaChunksTable)
      .where(eq(hostedMediaChunksTable.trackId, trackId))
      .orderBy(asc(hostedMediaChunksTable.chunkIndex));
    if (rows.length === 0) return null;
    const buffers = rows.map((r) => Buffer.from(r.dataBase64, 'base64'));
    return {
      data: Buffer.concat(buffers),
      fileName: rows[0].fileName,
      mimeType: rows[0].mimeType,
    };
  } catch (error) {
    console.error('Database query failed (getDbHostedAudioBuffer):', error);
    return null;
  }
}

export async function listDbHostedAudioTrackIds(stationId?: string): Promise<Set<string>> {
  const result = new Set<string>();
  if (!isSqlDatabaseConfigured()) return result;
  try {
    const query = stationId
      ? db
          .selectDistinct({ trackId: hostedMediaChunksTable.trackId })
          .from(hostedMediaChunksTable)
          .where(eq(hostedMediaChunksTable.stationId, stationId))
      : db
          .selectDistinct({ trackId: hostedMediaChunksTable.trackId })
          .from(hostedMediaChunksTable);
    const rows = await query;
    for (const r of rows) {
      if (r.trackId) result.add(r.trackId);
    }
  } catch (error) {
    console.error('Database query failed (listDbHostedAudioTrackIds):', error);
  }
  return result;
}

export async function deleteDbHostedAudioByTrackId(trackId: string): Promise<void> {
  if (!isSqlDatabaseConfigured() || !trackId) return;
  try {
    await db
      .delete(hostedMediaChunksTable)
      .where(eq(hostedMediaChunksTable.trackId, trackId));
  } catch (error) {
    console.error('Database query failed (deleteDbHostedAudioByTrackId):', error);
  }
}

export async function deleteDbHostedAudioByStationId(stationId: string): Promise<void> {
  if (!isSqlDatabaseConfigured() || !stationId) return;
  try {
    await db
      .delete(hostedMediaChunksTable)
      .where(eq(hostedMediaChunksTable.stationId, stationId));
  } catch (error) {
    console.error('Database query failed (deleteDbHostedAudioByStationId):', error);
  }
}

export async function upsertDbStationLogo(input: {
  stationId: string;
  mimeType: string;
  fileName: string;
  data: Buffer;
}): Promise<void> {
  if (!isSqlDatabaseConfigured() || !input.stationId || input.data.length === 0) return;
  try {
    const encoded = input.data.toString('base64');
    await db
      .insert(stationLogosTable)
      .values({
        stationId: input.stationId,
        mimeType: input.mimeType,
        fileName: input.fileName,
        dataBase64: encoded,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: stationLogosTable.stationId,
        set: {
          mimeType: input.mimeType,
          fileName: input.fileName,
          dataBase64: encoded,
          updatedAt: new Date(),
        },
      });
  } catch (error) {
    console.error('Database query failed (upsertDbStationLogo):', error);
  }
}

export async function getDbStationLogo(
  stationId: string
): Promise<{ data: Buffer; mimeType: string; fileName: string } | null> {
  if (!isSqlDatabaseConfigured() || !stationId) return null;
  try {
    const rows = await db
      .select()
      .from(stationLogosTable)
      .where(eq(stationLogosTable.stationId, stationId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      data: Buffer.from(row.dataBase64, 'base64'),
      mimeType: row.mimeType,
      fileName: row.fileName,
    };
  } catch (error) {
    console.error('Database query failed (getDbStationLogo):', error);
    return null;
  }
}

export async function deleteDbStationLogo(stationId: string): Promise<void> {
  if (!isSqlDatabaseConfigured() || !stationId) return;
  try {
    await db.delete(stationLogosTable).where(eq(stationLogosTable.stationId, stationId));
  } catch (error) {
    console.error('Database query failed (deleteDbStationLogo):', error);
  }
}
