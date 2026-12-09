import type {
  ComplianceFinding,
  ComplianceReviewRequest,
  ComplianceReviewResult,
  ComplianceRiskLevel,
  FindingSeverity,
  ReviewDecision,
  SemanticReviewOutput,
} from "./types.js";
import { maxSeverity, riskRank } from "./rule-engine.js";

export interface DecisionInput {
  request: ComplianceReviewRequest;
  ruleSetVersion: string;
  findings: ComplianceFinding[];
  semantic: SemanticReviewOutput;
  modelId: string;
  policyEvidenceStatus: "available" | "empty" | "unavailable";
  inputHash: string;
  latencyMs: number;
  reviewId: string;
  createdAt: string;
}

function asRiskLevel(severity: FindingSeverity | undefined): ComplianceRiskLevel {
  return severity ?? "low";
}

function mergeFindings(ruleFindings: readonly ComplianceFinding[], semanticFindings: readonly ComplianceFinding[]): ComplianceFinding[] {
  const merged: ComplianceFinding[] = [];
  const seen = new Set<string>();
  for (const finding of [...ruleFindings, ...semanticFindings]) {
    const key = `${finding.rule_id}:${finding.evidence_start ?? "x"}:${finding.evidence}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(finding);
  }
  return merged.sort((left, right) => riskRank(right.severity) - riskRank(left.severity));
}

function deriveMissingDisclosures(findings: readonly ComplianceFinding[], semantic: SemanticReviewOutput): string[] {
  const missing = new Set(semantic.missing_disclosures);
  for (const finding of findings) {
    if (finding.rule_id === "RISK_DISCLOSURE_MISSING") missing.add("投资风险提示");
    if (finding.rule_id === "PAST_PERFORMANCE_WARNING_MISSING") missing.add("历史业绩不代表未来表现");
    if (finding.rule_id === "CREDENTIAL_MISSING") missing.add("投顾执业编号和机构名称");
  }
  return [...missing];
}

function deriveSuggestedRevision(findings: readonly ComplianceFinding[], semantic: SemanticReviewOutput): string | undefined {
  if (semantic.suggested_revision) return semantic.suggested_revision;
  const suggestions = [...new Set(findings.map((finding) => finding.suggestion).filter(Boolean))];
  return suggestions.length ? suggestions.slice(0, 5).join("\n") : undefined;
}

export function decideComplianceReview(input: DecisionInput): ComplianceReviewResult {
  const findings = mergeFindings(input.findings, input.semantic.findings);
  const severity = maxSeverity(findings);
  const riskLevel = asRiskLevel(severity);
  const missingDisclosures = deriveMissingDisclosures(findings, input.semantic);
  const semanticIncomplete = input.semantic.semantic_review_status !== "completed";
  const unverifiedEvidence = findings.some((finding) => finding.source === "llm" && finding.evidence_verified === false);
  const semanticWithoutPolicy = input.semantic.findings.some((finding) => finding.policy_refs.length === 0);
  const hasCritical = findings.some((finding) => finding.severity === "critical");
  const hasHigh = findings.some((finding) => finding.severity === "high");
  const hasMedium = findings.some((finding) => finding.severity === "medium");

  let decision: ReviewDecision;
  if (hasCritical) {
    decision = "block";
  } else if (hasHigh) {
    decision = "revise";
  } else if (hasMedium || missingDisclosures.length > 0 || input.policyEvidenceStatus === "unavailable" && findings.length > 0) {
    decision = "manual_review";
  } else if (semanticIncomplete || input.policyEvidenceStatus !== "available") {
    // 规则可能通过，但语义审查没有完成、或没有取到可引用制度依据时不能自动放行。
    decision = "manual_review";
  } else if (findings.length > 0) {
    decision = "revise";
  } else {
    decision = "pass";
  }

  const requiresHumanReview = Boolean(
    input.request.scene === "marketing_material" ||
    decision !== "pass" ||
    semanticIncomplete ||
    unverifiedEvidence ||
    semanticWithoutPolicy ||
    input.policyEvidenceStatus !== "available"
  );
  const autoPublishAllowed = Boolean(
    input.request.scene === "advisor_reply" &&
    decision === "pass" &&
    !requiresHumanReview &&
    input.semantic.semantic_review_status === "completed"
  );

  const summaryParts = [
    decision === "pass" ? "未发现需要拦截的合规风险。" : `审查结论为 ${decision}。`,
    findings.length ? `发现 ${findings.length} 项风险。` : "规则层未发现明确风险。",
    semanticIncomplete ? `语义审查状态：${input.semantic.semantic_review_status}。` : "语义审查已完成。",
    missingDisclosures.length ? `缺失披露：${missingDisclosures.join("、")}。` : "",
  ];

  return {
    review_id: input.reviewId,
    scene: input.request.scene,
    decision,
    risk_level: riskLevel,
    findings,
    missing_disclosures: missingDisclosures,
    suggested_revision: deriveSuggestedRevision(findings, input.semantic),
    requires_human_review: requiresHumanReview,
    auto_publish_allowed: autoPublishAllowed,
    policy_version: input.request.policy_snapshot?.trim() || (typeof input.request.context?.policy_as_of === "string" && input.request.context.policy_as_of.trim()) || input.ruleSetVersion,
    rule_set_version: input.ruleSetVersion,
    model_id: input.modelId,
    semantic_review_status: input.semantic.semantic_review_status,
    policy_evidence_status: input.policyEvidenceStatus,
    input_hash: input.inputHash,
    latency_ms: Number(input.latencyMs.toFixed(1)),
    summary: summaryParts.filter(Boolean).join(" "),
    created_at: input.createdAt,
  };
}
