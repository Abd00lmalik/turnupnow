import { describe, expect, it } from "vitest";
import {
  countdownParts,
  formatAmount,
  looksLikeAddress,
  shortAddress,
} from "@/lib/format";

describe("formatAmount (stroops → display units, per asset)", () => {
  it("formats whole XLM without decimals", () => {
    expect(formatAmount(50_000_000, "XLM")).toBe("5");
    expect(formatAmount(0, "XLM")).toBe("0");
  });

  it("formats fractional XLM without trailing zeros", () => {
    expect(formatAmount(25_000_000, "XLM")).toBe("2.5");
    expect(formatAmount(12_345_000, "XLM")).toBe("1.2345");
  });

  it("keeps the asset's decimals when needed (XLM: 7)", () => {
    expect(formatAmount(10_000_001, "XLM")).toBe("1.0000001");
  });

  it("formats USDC with its own smallest unit (6 decimals)", () => {
    expect(formatAmount(5_000_000, "USDC")).toBe("5");
    expect(formatAmount(2_500_000, "USDC")).toBe("2.5");
    expect(formatAmount(1_234_500, "USDC")).toBe("1.2345");
  });

  it("groups thousands", () => {
    expect(formatAmount(15_000_000_000_000, "XLM")).toContain(",");
  });
});

describe("shortAddress", () => {
  it("shortens Stellar G addresses", () => {
    const g = "G" + "A".repeat(55);
    expect(shortAddress(g)).toBe("GAAAAA…AAAA");
  });

  it("returns short input unchanged", () => {
    expect(shortAddress("GABC")).toBe("GABC");
    expect(shortAddress("")).toBe("");
  });
});

describe("looksLikeAddress", () => {
  it("accepts Stellar strkeys and rejects everything else", () => {
    expect(looksLikeAddress("G" + "Z".repeat(55))).toBe(true);
    expect(looksLikeAddress("g1turnupdemowallet" + "0".repeat(22))).toBe(false);
    expect(looksLikeAddress("0x1234567890abcdef")).toBe(false);
    expect(looksLikeAddress("")).toBe(false);
  });
});

describe("countdownParts", () => {
  it("splits remaining time", () => {
    const now = 1_000_000_000_000;
    const target = now / 1000 + 86_400 + 3_600 + 60 + 5;
    expect(countdownParts(target, now)).toEqual({
      days: 1,
      hours: 1,
      minutes: 1,
      seconds: 5,
      total: 86_400_000 + 3_600_000 + 60_000 + 5_000,
    });
  });

  it("clamps past targets to zero", () => {
    /* target is unix seconds, now is epoch ms: 2s < 3s → past. */
    const parts = countdownParts(2, 3_000);
    expect(parts.total).toBeLessThan(0);
    expect(parts.days).toBe(0);
    expect(parts.seconds).toBe(0);
  });
});
