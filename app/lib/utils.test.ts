import { describe, it, expect } from "vitest";
import { formatPercent, formatUsd } from "./utils";

describe("formatUsd", () => {
  it.each([
    [0, "$0.00"],
    [5, "$0.05"],
    [1999, "$19.99"],
    [123456789, "$1,234,567.89"],
  ])("formats %i cents as %s", (cents, expected) => {
    expect(formatUsd(cents)).toBe(expected);
  });
});

describe("formatPercent", () => {
  it.each([
    [0, "0%"],
    [0.333, "33.3%"],
    [0.5, "50%"],
    [1, "100%"],
  ])("formats %d as %s", (fraction, expected) => {
    expect(formatPercent(fraction)).toBe(expected);
  });
});
