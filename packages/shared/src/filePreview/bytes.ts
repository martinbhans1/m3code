/**
 * Byte helpers the file previews share between the browser and React Native,
 * neither of which can be assumed to have `Buffer`, and React Native not
 * always `TextDecoder` or `Uint8Array.fromBase64`.
 */

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = (() => {
  const table = new Int16Array(256).fill(-1);
  for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
    table[BASE64_ALPHABET.charCodeAt(index)] = index;
  }
  // URL-safe variants decode too.
  table["-".charCodeAt(0)] = 62;
  table["_".charCodeAt(0)] = 63;
  return table;
})();

type Base64Uint8ArrayConstructor = Uint8ArrayConstructor & {
  fromBase64?: (value: string) => Uint8Array;
};

export function base64ToBytes(value: string): Uint8Array {
  const native = (Uint8Array as Base64Uint8ArrayConstructor).fromBase64;
  if (typeof native === "function") {
    try {
      return native(value);
    } catch {
      // Fall through to the tolerant decoder (whitespace, URL-safe alphabet).
    }
  }
  const output = new Uint8Array(Math.floor((value.length * 3) / 4) + 3);
  let outputLength = 0;
  let buffer = 0;
  let bits = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 61) break; // "="
    const sextet = code < 256 ? BASE64_LOOKUP[code]! : -1;
    if (sextet < 0) continue;
    buffer = (buffer << 6) | sextet;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output[outputLength++] = (buffer >> bits) & 0xff;
    }
  }
  return output.subarray(0, outputLength);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let result = "";
  const chunk: string[] = [];
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index]!;
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    const triple = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    chunk.push(
      BASE64_ALPHABET[(triple >> 18) & 63]! +
        BASE64_ALPHABET[(triple >> 12) & 63]! +
        (b === undefined ? "=" : BASE64_ALPHABET[(triple >> 6) & 63]!) +
        (c === undefined ? "=" : BASE64_ALPHABET[triple & 63]!),
    );
    if (chunk.length >= 4096) {
      result += chunk.join("");
      chunk.length = 0;
    }
  }
  return result + chunk.join("");
}

export function bytesToDataUri(mimeType: string, bytes: Uint8Array): string {
  return `data:${mimeType};base64,${bytesToBase64(bytes)}`;
}

let utf8Decoder: { decode: (input: Uint8Array) => string } | null | undefined;

/** Decode UTF-8 (dropping a byte-order mark), with a fallback where TextDecoder is missing. */
export function decodeUtf8(bytes: Uint8Array): string {
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const input = start === 0 ? bytes : bytes.subarray(start);
  if (utf8Decoder === undefined) {
    const Decoder = (globalThis as { TextDecoder?: new (label: string) => typeof utf8Decoder })
      .TextDecoder;
    try {
      utf8Decoder = Decoder ? new Decoder("utf-8") : null;
    } catch {
      utf8Decoder = null;
    }
  }
  if (utf8Decoder) return utf8Decoder.decode(input);

  let result = "";
  const parts: string[] = [];
  let index = 0;
  while (index < input.length) {
    const byte = input[index++]!;
    let codePoint: number;
    if (byte < 0x80) {
      codePoint = byte;
    } else if (byte >= 0xc0 && byte < 0xe0) {
      codePoint = ((byte & 0x1f) << 6) | (input[index++]! & 0x3f);
    } else if (byte >= 0xe0 && byte < 0xf0) {
      codePoint =
        ((byte & 0x0f) << 12) | ((input[index++]! & 0x3f) << 6) | (input[index++]! & 0x3f);
    } else if (byte >= 0xf0) {
      codePoint =
        ((byte & 0x07) << 18) |
        ((input[index++]! & 0x3f) << 12) |
        ((input[index++]! & 0x3f) << 6) |
        (input[index++]! & 0x3f);
    } else {
      codePoint = 0xfffd;
    }
    parts.push(String.fromCodePoint(codePoint > 0x10ffff ? 0xfffd : codePoint));
    if (parts.length >= 8192) {
      result += parts.join("");
      parts.length = 0;
    }
  }
  return result + parts.join("");
}

/** Decode UTF-16 text (SQLite, some XML), little- or big-endian. */
export function decodeUtf16(bytes: Uint8Array, littleEndian: boolean): string {
  const parts: string[] = [];
  let result = "";
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    const unit = littleEndian
      ? bytes[index]! | (bytes[index + 1]! << 8)
      : (bytes[index]! << 8) | bytes[index + 1]!;
    parts.push(String.fromCharCode(unit));
    if (parts.length >= 8192) {
      result += parts.join("");
      parts.length = 0;
    }
  }
  return result + parts.join("");
}

/** Decode text whose encoding is unknown: honour a UTF-16 byte-order mark, else UTF-8. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decodeUtf16(bytes.subarray(2), true);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decodeUtf16(bytes.subarray(2), false);
  return decodeUtf8(bytes);
}

export function startsWithBytes(bytes: Uint8Array, prefix: ReadonlyArray<number>): boolean {
  if (bytes.length < prefix.length) return false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (bytes[index] !== prefix[index]) return false;
  }
  return true;
}

export function formatByteSize(byteLength: number): string {
  if (byteLength < 1024) return `${byteLength} ${byteLength === 1 ? "byte" : "bytes"}`;
  const units = ["KB", "MB", "GB"];
  let value = byteLength / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
