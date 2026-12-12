import { describe, expect, it } from "vitest";
import { fileBadge } from "./display";

describe("fileBadge", () => {
  it("returns the upper-cased extension", () => {
    expect(fileBadge("report.final.pdf")).toBe("PDF");
    expect(fileBadge("photos.zip")).toBe("ZIP");
  });
  it("falls back to FILE when there is no usable extension", () => {
    expect(fileBadge("README")).toBe("FILE");
    expect(fileBadge(".env")).toBe("FILE");
    expect(fileBadge("name.")).toBe("FILE");
    expect(fileBadge("archive.verylongextension")).toBe("FILE");
  });
});
