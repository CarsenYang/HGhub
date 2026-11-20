const KEY = "hpp.adultGate";
type Gate = { salt: string; hash: string };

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
    return value && typeof value.salt === "string" && typeof value.hash === "string" ? { salt: value.salt, hash: value.hash } : null;
  } catch { return null; }
}
export function hasAdultGate(): boolean { return read() !== null; }
export async function setAdultGate(password: string): Promise<void> {
  const salt = randomHex();
  localStorage.setItem(KEY, JSON.stringify({ salt, hash: await digest(salt, password) }));
}
export async function verifyAdultPassword(password: string): Promise<boolean> {
  const gate = read();
  return !!gate && await digest(gate.salt, password) === gate.hash;
}
