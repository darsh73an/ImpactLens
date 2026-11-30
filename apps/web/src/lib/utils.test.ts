import { describe, expect, it } from "vitest";

import { cn } from "./utils";

describe("shared class-name utility", () => {
  it("joins strings, arrays, and conditional classes", () => {
    expect(cn("card", ["rounded-lg", false], { block: true, hidden: false })).toBe(
      "card rounded-lg block",
    );
  });

  it("omits absent classes", () => {
    expect(cn(null, undefined, false, "")).toBe("");
  });
});
