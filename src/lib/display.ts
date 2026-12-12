/** Short file type label for the badge next to a file name, such as "PDF" or "ZIP". */
export function fileBadge(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "FILE";
  const ext = name.slice(dot + 1);
  return /^[A-Za-z0-9]{1,5}$/.test(ext) ? ext.toUpperCase() : "FILE";
}
