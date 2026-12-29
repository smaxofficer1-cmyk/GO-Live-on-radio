import test from 'node:test';
import assert from 'node:assert/strict';
import { hashSessionToken } from '../db/repository.ts';
import { isSqlDatabaseConfigured } from '../db/index.ts';

test('hashSessionToken creates deterministic non-plaintext 64-char SHA-256 hex hashes', () => {
  const raw = 'glr_sampletoken_1234567890abcdef';
  const digestA = hashSessionToken(raw);
  const digestB = hashSessionToken(raw);
  const different = hashSessionToken('glr_sampletoken_different');

  assert.equal(digestA, digestB);
  assert.notEqual(digestA, raw);
  assert.notEqual(digestA, different);
  assert.match(digestA, /^[0-9a-f]{64}$/);
});

test('isSqlDatabaseConfigured checks SQL_HOST, SQL_USER, SQL_PASSWORD, and SQL_DB_NAME', () => {
  const prev = {
    SQL_HOST: process.env.SQL_HOST,
    SQL_USER: process.env.SQL_USER,
    SQL_PASSWORD: process.env.SQL_PASSWORD,
    SQL_DB_NAME: process.env.SQL_DB_NAME,
  };

  try {
    delete process.env.SQL_HOST;
    delete process.env.SQL_USER;
    delete process.env.SQL_PASSWORD;
    delete process.env.SQL_DB_NAME;
    assert.equal(isSqlDatabaseConfigured(), false);

    process.env.SQL_HOST = '127.0.0.1';
    process.env.SQL_USER = 'appuser';
    process.env.SQL_PASSWORD = 'secret';
    assert.equal(isSqlDatabaseConfigured(), false);

    process.env.SQL_DB_NAME = 'golive';
    assert.equal(isSqlDatabaseConfigured(), true);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
});
