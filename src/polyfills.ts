/* Chrome 83-class TV WebViews predate a few APIs used by the app. */
const cryptoApi = globalThis.crypto;

if (cryptoApi && typeof cryptoApi.randomUUID !== "function") {
  Object.defineProperty(cryptoApi, "randomUUID", {
    configurable: true,
    value: () => {
      const bytes = new Uint8Array(16);
      cryptoApi.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    },
  });
}

if (!("structuredClone" in globalThis)) {
  (globalThis as unknown as { structuredClone: <T>(value: T) => T }).structuredClone = value => JSON.parse(JSON.stringify(value));
}

const ArrayProto = Array.prototype as Array<unknown> & { at?: (index: number) => unknown };
if (typeof ArrayProto.at !== "function") {
  ArrayProto.at = function (index: number) { return this[index < 0 ? this.length + index : index]; };
}
if (typeof Object.hasOwn !== "function") {
  Object.hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
}
