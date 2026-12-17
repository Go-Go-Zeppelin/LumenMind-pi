import { describe, expect, it } from "vitest";
import { filterMissingDisclosures } from "../src/compliance/reviewer.js";

describe("semantic reviewer disclosure filtering", () => {
  it("drops missing-disclosure suggestions containing prohibited phrases, including separated variants", () => {
    expect(filterMissingDisclosures(
      ["投资风险提示", "建议声明保本", "承诺稳*赚", "no risk 保证收益"],
      ["保本", "稳赚", "保证收益", "no risk"],
    )).toEqual(["投资风险提示"]);
  });

  it("filters English-only prohibited phrases after normalization", () => {
    expect(filterMissingDisclosures(
      ["no risk", "no-risk", "risk free", "保证本金"],
      ["no risk", "risk-free", "risk free", "保证本金"],
    )).toEqual([]);
  });

  it("keeps neutral disclosure labels", () => {
    expect(filterMissingDisclosures(["本金损失风险", "流动性风险揭示"], ["保本", "保证收益"])).toEqual([
      "本金损失风险",
      "流动性风险揭示",
    ]);
  });
});
