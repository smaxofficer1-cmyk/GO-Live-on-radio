import type { HostedStation } from '../types/studio.ts';

export function normalizeEmail(raw: string): string {
  return (raw || '').trim().toLowerCase();
}

export function normalizePhoneNumber(raw: string): string {
  const trimmed = (raw || '').trim();
  const hasPlus = trimmed.startsWith('+');
  const digitsOnly = trimmed.replace(/\D/g, '');
  if (!digitsOnly) return '';
  return hasPlus ? `+${digitsOnly}` : digitsOnly;
}

export function isValidEmail(email: string): boolean {
  const clean = normalizeEmail(email);
  return clean.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean);
}

export function isValidPhoneNumber(phone: string): boolean {
  const normalized = normalizePhoneNumber(phone);
  const digits = normalized.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

export function validateSignUpInput(input: {
  name?: string;
  email: string;
  phone: string;
  password: string;
}): {
  valid: boolean;
  name: string;
  email: string;
  phone: string;
  password: string;
  error?: string;
} {
  const email = normalizeEmail(input.email);
  const phone = normalizePhoneNumber(input.phone);
  const password = String(input.password || '');
  const rawName = (input.name || '').trim().replace(/\s+/g, ' ');
  const fallbackName = email ? email.split('@')[0] : 'Broadcaster';
  const name = (rawName || fallbackName).slice(0, 60);

  if (!isValidEmail(email)) {
    return {
      valid: false,
      name,
      email,
      phone,
      password,
      error: 'Enter a valid email address.',
    };
  }

  if (!isValidPhoneNumber(phone)) {
    return {
      valid: false,
      name,
      email,
      phone,
      password,
      error: 'Enter a valid phone number (7 to 15 digits, with optional + country code).',
    };
  }

  if (password.length < 6) {
    return {
      valid: false,
      name,
      email,
      phone,
      password,
      error: 'Password must be at least 6 characters long.',
    };
  }

  return {
    valid: true,
    name,
    email,
    phone,
    password,
  };
}

export function classifyLoginIdentifier(rawIdentifier: string): {
  kind: 'email' | 'phone' | 'invalid';
  normalized: string;
} {
  const trimmed = (rawIdentifier || '').trim();
  if (!trimmed) return { kind: 'invalid', normalized: '' };
  if (trimmed.includes('@')) {
    const email = normalizeEmail(trimmed);
    return isValidEmail(email)
      ? { kind: 'email', normalized: email }
      : { kind: 'invalid', normalized: email };
  }
  const phone = normalizePhoneNumber(trimmed);
  return isValidPhoneNumber(phone)
    ? { kind: 'phone', normalized: phone }
    : { kind: 'invalid', normalized: phone };
}

export function validateLoginInput(input: {
  identifier: string;
  password: string;
}): {
  valid: boolean;
  kind: 'email' | 'phone' | 'invalid';
  normalizedIdentifier: string;
  password: string;
  error?: string;
} {
  const classified = classifyLoginIdentifier(input.identifier);
  const password = String(input.password || '');

  if (classified.kind === 'invalid') {
    return {
      valid: false,
      kind: 'invalid',
      normalizedIdentifier: classified.normalized,
      password,
      error: 'Enter a valid email address or phone number.',
    };
  }

  if (!password) {
    return {
      valid: false,
      kind: classified.kind,
      normalizedIdentifier: classified.normalized,
      password,
      error: 'Enter your account password.',
    };
  }

  return {
    valid: true,
    kind: classified.kind,
    normalizedIdentifier: classified.normalized,
    password,
  };
}

export function phonesMatch(storedPhone: string, inputPhone: string): boolean {
  const a = normalizePhoneNumber(storedPhone);
  const b = normalizePhoneNumber(inputPhone);
  if (!a || !b) return false;
  if (a === b) return true;
  const digitsA = a.replace(/\D/g, '');
  const digitsB = b.replace(/\D/g, '');
  if (!digitsA || !digitsB) return false;
  if (digitsA === digitsB) return true;
  const strippedA = digitsA.replace(/^0+/, '');
  const strippedB = digitsB.replace(/^0+/, '');
  if (!strippedA || !strippedB) return false;
  if (strippedA === strippedB) return true;
  // Allow matching when one omits country code prefix (min 8 significant digits)
  if (strippedA.length >= 8 && strippedB.length >= 8) {
    return strippedA.endsWith(strippedB) || strippedB.endsWith(strippedA);
  }
  return false;
}

export function countUserStations(
  stations: Pick<HostedStation, 'ownerUserId'>[],
  userId?: string | null
): number {
  if (!userId) return 0;
  return stations.filter((st) => st.ownerUserId === userId).length;
}
