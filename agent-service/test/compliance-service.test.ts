import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComplianceService } from "../src/compliance/compliance-service.js";
import { config } from "../src/config.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function harness() {
  const dir = mkdtempSync(path.join(tmpdir(), "lumenmind-compliance-"));
  dirs.push(dir);
  const infrastructure = {
    searchCompliancePolicies: vi.fn().mockResolvedValue({
      query: "test",
      results: [{
        id: "policy-1",
        title: "营销宣传审核口径（演示）",
        content: "不得承诺收益。投资有风险。",
        score: 0.9,
        metadata: { doc_id: "DEMO-1", version: "v1.0", article: "3.1" },
      }],
      reranked: false,
    }),
  };
  const service = new ComplianceService({
    ...config,
    apiKey: "",
    complianceSemanticReview: false,
    complianceAuditDbPath: path.join(dir, "audit.sqlite3"),
  }, infrastructure as never);
  return { service, infrastructure, dir };
}

describe("ComplianceService", () => {
  it("严重违规返回 block，并持久化审计记录和人工复核结论", async () => {
    const { service, infrastructure } = harness();
    const result = await service.review({
      scene: "marketing_material",
      content: { title: "产品宣传", text: "本产品保本保收益，年化8%。客户电话13800138000。" },
      context: { advisor_license_no: "A123", institution_name: "示例证券" },
    });

    expect(result.decision).toBe("block");
    expect(result.findings.map((finding) => finding.rule_id)).toContain("PROMISE_RETURN");
    expect(result.findings.map((finding) => finding.rule_id)).toContain("SENSITIVE_PHONE");
    expect(result.requires_human_review).toBe(true);
    expect(infrastructure.searchCompliancePolicies).toHaveBeenCalledOnce();

    const record = service.getReview(result.review_id);
    expect(record?.masked_content).not.toContain("13800138000");
    expect(record?.masked_content).toContain("***********");

    const decided = service.recordHumanDecision(result.review_id, {
      decision: "rejected",
      reviewer_id: "reviewer-1",
      comment: "禁止发布",
      decided_at: new Date().toISOString(),
    });
    expect(decided.human_decision).toMatchObject({ decision: "rejected", reviewer_id: "reviewer-1" });
    expect(service.listReviews()).toHaveLength(1);
  });

  it("没有语义模型时，规则未命中也会转人工而不是自动放行", async () => {
    const { service } = harness();
    const result = await service.review({
      scene: "advisor_reply",
      content: { text: "已为您记录问题，我们会继续跟进。" },
      context: {},
    });
    expect(result.decision).toBe("manual_review");
    expect(result.semantic_review_status).toBe("skipped_disabled");
    expect(result.requires_human_review).toBe(true);
    expect(result.auto_publish_allowed).toBe(false);
  });
});
