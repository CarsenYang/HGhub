const KEY = "hpp.adultGate";
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
type Gate = { salt: string; hash: string; recoverySalt: string; recoveryHash: string };

function encode(bytes: Uint8Array): string {
  return [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
}
function randomHex(bytes = 16): string {
  const value = new Uint8Array(bytes);
  crypto.getRandomValues(value);
  return encode(value);
}
async function digest(salt: string, value: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${salt}:${value}`);
  return encode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}
function read(): Gate | null {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || "null") as Partial<Gate> | null;
    return value && typeof value.salt === "string" && typeof value.hash === "string"
      && typeof value.recoverySalt === "string" && typeof value.recoveryHash === "string"
      ? value as Gate : null;
  } catch { return null; }
}
export function hasAdultGate(): boolean { return read() !== null; }
export function normalizeRecovery(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
export function createRecoveryCode(): string {
  const values = new Uint8Array(10);
  crypto.getRandomValues(values);
  const raw = Array.from(values, value => ALPHABET[value % ALPHABET.length]).join("");
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}
export async function setAdultGate(password: string, recoveryCode: string): Promise<void> {
  const salt = randomHex(), recoverySalt = randomHex();
  const gate: Gate = { salt, hash: await digest(salt, password), recoverySalt, recoveryHash: await digest(recoverySalt, normalizeRecovery(recoveryCode)) };
  localStorage.setItem(KEY, JSON.stringify(gate));
}
export async function verifyAdultPassword(password: string): Promise<boolean> {
  const gate = read();
  return !!gate && await digest(gate.salt, password) === gate.hash;
}
export async function verifyRecoveryCode(code: string): Promise<boolean> {
  const gate = read();
  return !!gate && await digest(gate.recoverySalt, normalizeRecovery(code)) === gate.recoveryHash;
}
export function clearAdultGate(): void {
  localStorage.removeItem(KEY);
}
