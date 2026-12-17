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

  it("不会把不构成投资建议声明当作投资风险提示", () => {
    const findings = engine.evaluate(marketing("本基金内容不构成投资建议。"));
    expect(findings.map((finding) => finding.rule_id)).toContain("RISK_DISCLOSURE_MISSING");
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

  it("检查具体投顾建议的依据与风险提示", () => {
    const request: ComplianceReviewRequest = {
      scene: "advisor_reply",
      content: { text: "建议买入600000，目标价12元。" },
      context: { advisor_qualification_status: "verified", suitability_completed: true },
    };
    expect(engine.evaluate(request).map((finding) => finding.rule_id)).toContain("ADVICE_BASIS_AND_RISK_MISSING");

    request.content.text = "根据研究报告分析，建议买入600000。该建议存在价格波动和本金亏损风险。";
    expect(engine.evaluate(request).map((finding) => finding.rule_id)).not.toContain("ADVICE_BASIS_AND_RISK_MISSING");
  });

  it("要求投顾资格状态来自上下文核验", () => {
    const request: ComplianceReviewRequest = {
      scene: "advisor_reply",
      content: { text: "建议买入600000，投资存在波动风险。" },
      context: { suitability_completed: true },
    };
    expect(engine.evaluate(request).map((finding) => finding.rule_id)).toContain("ADVISOR_QUALIFICATION_UNVERIFIED");

    request.context = { suitability_completed: true, advisor_qualification_status: "verified" };
    expect(engine.evaluate(request).map((finding) => finding.rule_id)).not.toContain("ADVISOR_QUALIFICATION_UNVERIFIED");
  });

  it("仅拦截冲突系统标记且正文涉及同一证券的建议", () => {
    const request: ComplianceReviewRequest = {
      scene: "advisor_reply",
      content: { text: "建议买入600000，投资存在波动风险。" },
      context: { security_conflict_status: "identified", security_identifier: "600000" },
    };
    const finding = engine.evaluate(request).find((item) => item.rule_id === "KNOWN_SECURITY_CONFLICT");
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe("high");

    request.content.text = "建议买入000001，投资存在波动风险。";
    expect(engine.evaluate(request).map((finding) => finding.rule_id)).not.toContain("KNOWN_SECURITY_CONFLICT");
  });

  it("要求具体投资建议关联可追踪的服务记录", () => {
    const request: ComplianceReviewRequest = {
      scene: "advisor_reply",
      content: { text: "建议买入600000，投资存在波动风险。" },
      context: { advisor_qualification_status: "verified", suitability_completed: true },
    };
    expect(engine.evaluate(request).map((finding) => finding.rule_id)).toContain("INVESTMENT_ADVICE_RECORD_MISSING");

    request.context = { ...request.context, advice_record_id: "record-123" };
    expect(engine.evaluate(request).map((finding) => finding.rule_id)).not.toContain("INVESTMENT_ADVICE_RECORD_MISSING");
  });

  it("仅拦截公众媒体中针对具体证券的买卖建议", () => {
    const request: ComplianceReviewRequest = {
      scene: "advisor_reply",
      content: { text: "建议买入600000，投资存在波动风险。" },
      context: { channel: "public_media", security_identifier: "600000" },
    };
    expect(engine.evaluate(request).map((finding) => finding.rule_id)).toContain("PUBLIC_MEDIA_SPECIFIC_SECURITY_ADVICE");

    request.context = { channel: "private_chat", security_identifier: "600000" };
    expect(engine.evaluate(request).map((finding) => finding.rule_id)).not.toContain("PUBLIC_MEDIA_SPECIFIC_SECURITY_ADVICE");

    request.context = { channel: "public_media", security_identifier: "000001" };
    expect(engine.evaluate(request).map((finding) => finding.rule_id)).not.toContain("PUBLIC_MEDIA_SPECIFIC_SECURITY_ADVICE");
  });

  it("提示核验营销业绩和排名数据口径", () => {
    const performance = engine.evaluate(marketing("本策略过去三年年化收益率为8%。"));
    expect(performance.map((finding) => finding.rule_id)).toContain("PERFORMANCE_CLAIM_BASIS_MISSING");

    const ranking = engine.evaluate(marketing("本策略排名第一，是行业冠军。"));
    expect(ranking.map((finding) => finding.rule_id)).toContain("RANKING_CLAIM_BASIS_MISSING");
  });
});
