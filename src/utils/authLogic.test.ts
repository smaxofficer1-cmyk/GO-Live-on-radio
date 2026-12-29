import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLoginIdentifier,
  countUserStations,
  normalizeEmail,
  normalizePhoneNumber,
  phonesMatch,
  validateLoginInput,
  validateSignUpInput,
} from './authLogic.ts';

test('normalizeEmail and normalizePhoneNumber sanitize creator credentials', () => {
  assert.equal(normalizeEmail('  DJ.Maya@Wazobia.FM  '), 'dj.maya@wazobia.fm');
  assert.equal(normalizePhoneNumber(' +234 803-555-0199 '), '+2348035550199');
  assert.equal(normalizePhoneNumber('(415) 555-2671'), '4155552671');
});

test('validateSignUpInput validates email, phone number, and password rules', () => {
  const valid = validateSignUpInput({
    name: '  DJ   Maya ',
    email: 'Maya@Station.fm',
    phone: '+1 (415) 555-2671',
    password: 'studio-pass-99',
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.name, 'DJ Maya');
  assert.equal(valid.email, 'maya@station.fm');
  assert.equal(valid.phone, '+14155552671');

  const badEmail = validateSignUpInput({
    name: 'Host',
    email: 'not-an-email',
    phone: '+2348035550199',
    password: 'password123',
  });
  assert.equal(badEmail.valid, false);
  assert.match(badEmail.error || '', /email/i);

  const badPhone = validateSignUpInput({
    name: 'Host',
    email: 'host@radio.fm',
    phone: '123',
    password: 'password123',
  });
  assert.equal(badPhone.valid, false);
  assert.match(badPhone.error || '', /phone/i);

  const shortPass = validateSignUpInput({
    name: 'Host',
    email: 'host@radio.fm',
    phone: '+2348035550199',
    password: '123',
  });
  assert.equal(shortPass.valid, false);
  assert.match(shortPass.error || '', /6 characters/i);
});

test('classifyLoginIdentifier and validateLoginInput support both email and phone login', () => {
  assert.deepEqual(classifyLoginIdentifier('  Creator@FM.ng '), {
    kind: 'email',
    normalized: 'creator@fm.ng',
  });
  assert.deepEqual(classifyLoginIdentifier('+234 803 555 0199'), {
    kind: 'phone',
    normalized: '+2348035550199',
  });

  const phoneLogin = validateLoginInput({
    identifier: '+234 (803) 555-0199',
    password: 'secret-password',
  });
  assert.equal(phoneLogin.valid, true);
  assert.equal(phoneLogin.kind, 'phone');
  assert.equal(phoneLogin.normalizedIdentifier, '+2348035550199');

  const emailLogin = validateLoginInput({
    identifier: 'DJ@LagosBeats.fm',
    password: 'secret-password',
  });
  assert.equal(emailLogin.valid, true);
  assert.equal(emailLogin.kind, 'email');
  assert.equal(emailLogin.normalizedIdentifier, 'dj@lagosbeats.fm');
});

test('phonesMatch allows logins with or without + prefix or formatting', () => {
  assert.equal(phonesMatch('+14155552671', '1 (415) 555-2671'), true);
  assert.equal(phonesMatch('+14155552671', '4155552671'), true);
  assert.equal(phonesMatch('+2348035550199', '234 803 555 0199'), true);
  assert.equal(phonesMatch('+2348035550199', '0803 555 0199'), true);
  assert.equal(phonesMatch('08035550199', '+2348035550199'), true);
  assert.equal(phonesMatch('+14155552671', '+14155559999'), false);
  assert.equal(phonesMatch('', '4155552671'), false);
});

test('countUserStations accurately counts stations owned by a creator', () => {
  const stations = [
    { ownerUserId: 'usr-1' },
    { ownerUserId: undefined },
    { ownerUserId: 'usr-2' },
    { ownerUserId: 'usr-1' },
  ];
  assert.equal(countUserStations(stations, 'usr-1'), 2);
  assert.equal(countUserStations(stations, 'usr-2'), 1);
  assert.equal(countUserStations(stations, 'usr-3'), 0);
  assert.equal(countUserStations(stations, null), 0);
});
