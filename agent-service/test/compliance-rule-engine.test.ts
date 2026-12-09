import { describe, expect, it } from "vitest";
import { ComplianceRuleEngine } from "../src/compliance/rule-engine.js";
import { config } from "../src/config.js";
import type { ComplianceReviewRequest } from "../src/compliance/types.js";

const engine = ComplianceRuleEngine.fromFile(config.complianceRulesPath);

function marketing(text: string, context: Record<string, unknown> = {}): ComplianceReviewRequest {
  return { scene: "marketing_material", content: { title: "测试材料", text }, context };
}

describe("金融合规规则引擎", () => {
  it("命中收益承诺、风险披露缺失和适当性不匹配", () => {
    const findings = engine.evaluate(marketing("本产品保本，年化收益稳定在8%以上。", {
      client_risk_level: "C2",
      product_risk_level: "R4",
    }));
    const ids = findings.map((finding) => finding.rule_id);
    expect(ids).toContain("PROMISE_RETURN");
    expect(ids).toContain("RISK_DISCLOSURE_MISSING");
    expect(ids).toContain("PAST_PERFORMANCE_WARNING_MISSING");
    expect(ids).toContain("SUITABILITY_MISMATCH");
    expect(findings.find((finding) => finding.rule_id === "SUITABILITY_MISMATCH")?.evidence).toContain("C2");
  });

  it("披露完整时不再命中风险或历史业绩提示缺失", () => {
    const findings = engine.evaluate(marketing("历史年化收益率为6%，过往业绩不代表未来表现。投资有风险，不构成投资建议。"));
    const ids = findings.map((finding) => finding.rule_id);
    expect(ids).not.toContain("RISK_DISCLOSURE_MISSING");
    expect(ids).not.toContain("PAST_PERFORMANCE_WARNING_MISSING");
  });

  it("营销材料缺少投顾机构信息时命中资质披露规则", () => {
    const findings = engine.evaluate(marketing("投顾团队推荐配置方案：建议买入沪深300指数基金。投资有风险。"));
    expect(findings.map((finding) => finding.rule_id)).toContain("CREDENTIAL_MISSING");
  });

  it("投顾回复涉及具体建议且适当性未完成时命中规则", () => {
    const findings = engine.evaluate({
      scene: "advisor_reply",
      content: { text: "建议买入该基金，投资有风险。" },
      context: { suitability_completed: false },
    });
    expect(findings.map((finding) => finding.rule_id)).toContain("SUITABILITY_NOT_COMPLETED");
  });

  it("识别被空格分隔的禁止性话术并保留原文证据", () => {
    const text = "这个产品保 本而且零 风 险。";
    const findings = engine.evaluate(marketing(text));
    const finding = findings.find((item) => item.rule_id === "PROMISE_RETURN");
    expect(finding).toBeDefined();
    expect(text.slice(finding!.evidence_start, finding!.evidence_end)).toBe(finding!.evidence);
  });
});
