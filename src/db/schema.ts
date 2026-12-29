import { relations } from 'drizzle-orm';
import { integer, jsonb, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import type { HostedStation, StationProfile } from '../types/studio.ts';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  firebaseUid: text('firebase_uid').unique(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  phone: text('phone').notNull().default(''),
  passwordSalt: text('password_salt').notNull().default(''),
  passwordHash: text('password_hash').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const userSessions = pgTable('user_sessions', {
  id: serial('id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  userUid: text('user_uid')
    .references(() => users.uid, { onDelete: 'cascade' })
    .notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const hostedStationsTable = pgTable('hosted_stations', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  ownerUid: text('owner_uid').references(() => users.uid, { onDelete: 'set null' }),
  ownerLabel: text('owner_label').notNull().default(''),
  name: text('name').notNull(),
  tagline: text('tagline').notNull().default(''),
  genre: text('genre').notNull().default(''),
  stationJson: jsonb('station_json').$type<HostedStation>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const hostedMediaChunksTable = pgTable('hosted_media_chunks', {
  id: serial('id').primaryKey(),
  stationId: text('station_id')
    .notNull()
    .references(() => hostedStationsTable.id, { onDelete: 'cascade' }),
  trackId: text('track_id').notNull(),
  chunkIndex: integer('chunk_index').notNull(),
  dataBase64: text('data_base64').notNull(),
  fileName: text('file_name').notNull(),
  mimeType: text('mime_type').notNull().default('audio/mpeg'),
  sizeBytes: integer('size_bytes').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const stationLogosTable = pgTable('station_logos', {
  stationId: text('station_id')
    .primaryKey()
    .references(() => hostedStationsTable.id, { onDelete: 'cascade' }),
  mimeType: text('mime_type').notNull(),
  fileName: text('file_name').notNull().default('logo.png'),
  dataBase64: text('data_base64').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const studioWorkspacesTable = pgTable('studio_workspaces', {
  ownerUid: text('owner_uid')
    .primaryKey()
    .references(() => users.uid, { onDelete: 'cascade' }),
  activeStationId: text('active_station_id').notNull().default(''),
  workspaceMode: text('workspace_mode').notNull().default('live'),
  stationsJson: jsonb('stations_json').$type<StationProfile[]>().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many, one }) => ({
  sessions: many(userSessions),
  hostedStations: many(hostedStationsTable),
  studioWorkspace: one(studioWorkspacesTable, {
    fields: [users.uid],
    references: [studioWorkspacesTable.ownerUid],
  }),
}));

export const userSessionsRelations = relations(userSessions, ({ one }) => ({
  user: one(users, {
    fields: [userSessions.userUid],
    references: [users.uid],
  }),
}));

export const hostedStationsRelations = relations(hostedStationsTable, ({ one, many }) => ({
  owner: one(users, {
    fields: [hostedStationsTable.ownerUid],
    references: [users.uid],
  }),
  mediaChunks: many(hostedMediaChunksTable),
  logo: one(stationLogosTable, {
    fields: [hostedStationsTable.id],
    references: [stationLogosTable.stationId],
  }),
}));

export const hostedMediaChunksRelations = relations(hostedMediaChunksTable, ({ one }) => ({
  station: one(hostedStationsTable, {
    fields: [hostedMediaChunksTable.stationId],
    references: [hostedStationsTable.id],
  }),
}));

export const stationLogosRelations = relations(stationLogosTable, ({ one }) => ({
  station: one(hostedStationsTable, {
    fields: [stationLogosTable.stationId],
    references: [hostedStationsTable.id],
  }),
}));

export const studioWorkspacesRelations = relations(studioWorkspacesTable, ({ one }) => ({
  owner: one(users, {
    fields: [studioWorkspacesTable.ownerUid],
    references: [users.uid],
  }),
}));
