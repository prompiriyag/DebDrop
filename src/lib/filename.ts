// Names arrive from other devices, so treat them as untrusted input.
const BACKSLASH = String.fromCharCode(92);
const PATH_CHARS = new Set(["/", BACKSLASH, ":", "*", "?", '"', "<", ">", "|"]);
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_LENGTH = 180;

/** Control characters and the Unicode direction overrides used to disguise file extensions. */
function isForbiddenCodePoint(code: number): boolean {
  return (
    code < 0x20 ||
    code === 0x7f ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

export function sanitizeFilename(input: string): string {
  let name = "";
  for (const ch of input) {
    if (isForbiddenCodePoint(ch.codePointAt(0) ?? 0)) continue;
    name += PATH_CHARS.has(ch) ? "_" : ch;
  }
  name = name.trim().replace(/[. ]+$/, "");

  if (name === "" || /^\.+$/.test(name)) return "file";
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`;

  if (name.length > MAX_LENGTH) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    name = name.slice(0, MAX_LENGTH - ext.length) + ext;
  }
  return name;
}

const RISKY_EXTENSIONS = new Set([
  "exe", "msi", "bat", "cmd", "com", "scr", "ps1", "vbs", "vbe", "js", "jse",
  "wsf", "hta", "jar", "apk", "dmg", "pkg", "app", "sh", "lnk", "reg", "dll",
]);

export function isRiskyFile(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return false;
  return RISKY_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}
