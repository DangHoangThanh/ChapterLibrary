import argon2 from 'argon2';

const ARGON2_OPTIONS: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

let dummyHashPromise: Promise<string> | null = null;

function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash(
      'constant-time-dummy-password-placeholder',
      ARGON2_OPTIONS,
    );
  }
  return dummyHashPromise;
}

export async function hashPassword(plainText: string): Promise<string> {
  return argon2.hash(plainText, ARGON2_OPTIONS);
}

export async function verifyPassword(
  passwordHash: string,
  plainText: string,
): Promise<boolean> {
  try {
    return await argon2.verify(passwordHash, plainText);
  } catch {
    return false;
  }
}

export async function verifyDummyPassword(plainText: string): Promise<void> {
  const hash = await getDummyHash();
  await verifyPassword(hash, plainText);
}
