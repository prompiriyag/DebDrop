import { describe, expect, it } from "vitest";
import { isRiskyFile, sanitizeFilename } from "./filename";

describe("sanitizeFilename", () => {
  it("keeps ordinary names", () => {
    expect(sanitizeFilename("holiday photo (1).jpg")).toBe("holiday photo (1).jpg");
  });

  it("replaces path separators and reserved characters", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe(".._.._etc_passwd");
    expect(sanitizeFilename("a" + String.fromCharCode(92) + "b:c*d?.txt")).toBe("a_b_c_d_.txt");
  });

  it("strips control characters and direction overrides", () => {
    const rlo = String.fromCharCode(0x202e);
    const nul = String.fromCharCode(0);
    expect(sanitizeFilename("invoice" + rlo + "fdp.exe")).toBe("invoicefdp.exe");
    expect(sanitizeFilename("a" + nul + "b.txt")).toBe("ab.txt");
  });

  it("falls back for empty or dot-only names", () => {
    expect(sanitizeFilename("")).toBe("file");
    expect(sanitizeFilename("...")).toBe("file");
    expect(sanitizeFilename("   ")).toBe("file");
  });

  it("avoids Windows reserved device names and trailing dots", () => {
    expect(sanitizeFilename("CON.txt")).toBe("_CON.txt");
    expect(sanitizeFilename("report.")).toBe("report");
  });

  it("truncates long names but keeps the extension", () => {
    const result = sanitizeFilename("a".repeat(400) + ".pdf");
    expect(result.length).toBe(180);
    expect(result.endsWith(".pdf")).toBe(true);
  });
});

describe("isRiskyFile", () => {
  it("flags executable and script extensions case-insensitively", () => {
    expect(isRiskyFile("setup.EXE")).toBe(true);
    expect(isRiskyFile("run.sh")).toBe(true);
  });

  it("does not flag documents or extensionless names", () => {
    expect(isRiskyFile("notes.pdf")).toBe(false);
    expect(isRiskyFile("README")).toBe(false);
  });
});
