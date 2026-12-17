import { createHash, randomUUID } from "node:crypto";
import type { AppConfig } from "../config.js";
import type { InfrastructureClient } from "../clients/infrastructure.js";
import { ComplianceAuditStore } from "./audit-store.js";
import { decideComplianceReview } from "./decision.js";
import { maskSensitiveText, maskUnknown } from "./privacy.js";
import { ComplianceSemanticReviewer } from "./reviewer.js";
import { ComplianceRuleEngine } from "./rule-engine.js";
import {
  ComplianceError,
  type ComplianceContext,
  type CompliancePolicySearchResponse,
  type ComplianceReviewRecord,
  type ComplianceReviewRequest,
  type ComplianceReviewResult,
  type ComplianceScene,
  type ComplianceServiceLike,
  type HumanReviewDecision,
  type PolicyChunk,
} from "./types.js";

const SCENES = new Set<ComplianceScene>(["marketing_material", "advisor_reply"]);

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function parseComplianceRequest(raw: unknown, maxChars = 20_000): ComplianceReviewRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ComplianceError("请求体必须是 JSON 对象", 400);
  const body = raw as Record<string, unknown>;
  const scene = asNonEmptyString(body.scene) as ComplianceScene | undefined;
  if (!scene || !SCENES.has(scene)) throw new ComplianceError("scene 必须是 marketing_material 或 advisor_reply", 400);
  const contentRaw = body.content;
  if (!contentRaw || typeof contentRaw !== "object" || Array.isArray(contentRaw)) {
    throw new ComplianceError("content 必须是包含 text 的对象", 400);
  }
  const content = contentRaw as Record<string, unknown>;
  const text = asNonEmptyString(content.text);
  if (!text) throw new ComplianceError("content.text 不能为空", 400);
  if (Array.from(text).length > maxChars) throw new ComplianceError(`content.text 超过 ${maxChars} 字符限制`, 413);
  const title = asNonEmptyString(content.title);
  if (body.context !== undefined && (body.context === null || typeof body.context !== "object" || Array.isArray(body.context))) {
    throw new ComplianceError("context 必须是对象", 400);
  }
  if (body.policy_snapshot !== undefined && typeof body.policy_snapshot !== "string") {
    throw new ComplianceError("policy_snapshot 必须是字符串", 400);
  }
  return {
    scene,
    content: { text, ...(title ? { title } : {}) },
    context: (body.context ?? {}) as ComplianceContext,
    ...(asNonEmptyString(body.policy_snapshot) ? { policy_snapshot: asNonEmptyString(body.policy_snapshot) } : {}),
  };
}

export function parseHumanDecision(raw: unknown): HumanReviewDecision {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ComplianceError("请求体必须是 JSON 对象", 400);
  const body = raw as Record<string, unknown>;
  const decision = asNonEmptyString(body.decision);
  if (decision !== "approved" && decision !== "rejected" && decision !== "revise_requested") {
    throw new ComplianceError("decision 必须是 approved、rejected 或 revise_requested", 400);
  }
  const reviewerId = asNonEmptyString(body.reviewer_id);
  if (!reviewerId) throw new ComplianceError("reviewer_id 不能为空", 400);
  return {
    decision,
    reviewer_id: reviewerId,
    comment: asNonEmptyString(body.comment),
    decided_at: new Date().toISOString(),
  };
}

export class ComplianceService implements ComplianceServiceLike {
  private readonly ruleEngine: ComplianceRuleEngine;
  private readonly semanticReviewer: ComplianceSemanticReviewer;
  private readonly auditStore: ComplianceAuditStore;

  constructor(
    private readonly appConfig: AppConfig,
    private readonly infrastructure: InfrastructureClient,
    options: {
      ruleEngine?: ComplianceRuleEngine;
      semanticReviewer?: ComplianceSemanticReviewer;
      auditStore?: ComplianceAuditStore;
    } = {},
  ) {
    this.ruleEngine = options.ruleEngine ?? ComplianceRuleEngine.fromFile(appConfig.complianceRulesPath);
    this.semanticReviewer = options.semanticReviewer ?? new ComplianceSemanticReviewer(appConfig);
    this.auditStore = options.auditStore ?? new ComplianceAuditStore(appConfig.complianceAuditDbPath);
  }

  async review(request: ComplianceReviewRequest, signal?: AbortSignal): Promise<ComplianceReviewResult> {
    const startedAt = performance.now();
    signal?.throwIfAborted();
    const maskedContent = maskSensitiveText(request.content.text);
    const maskedRequest: ComplianceReviewRequest = {
      ...request,
      content: { ...request.content, text: maskedContent },
      context: maskUnknown(request.context ?? {}) as ComplianceContext,
    };
    const ruleFindings = this.ruleEngine.evaluate(request);

    let policyResponse: CompliancePolicySearchResponse | undefined;
    let policyEvidenceStatus: ComplianceReviewResult["policy_evidence_status"] = "empty";
    try {
      policyResponse = await this.infrastructure.searchCompliancePolicies(
        `${request.content.title ?? ""}\n${maskedContent}`.slice(0, 6000),
        this.appConfig.compliancePolicyTopK,
        {
          channel: typeof request.context?.channel === "string" ? request.context.channel : undefined,
          product_type: typeof request.context?.product_type === "string" ? request.context.product_type : undefined,
          policy_as_of: request.policy_snapshot?.trim() || (typeof request.context?.policy_as_of === "string" ? request.context.policy_as_of : undefined),
        },
        signal,
      );
      policyEvidenceStatus = policyResponse.results.length ? "available" : "empty";
    } catch (error) {
      if (signal?.aborted) signal.throwIfAborted();
      policyEvidenceStatus = "unavailable";
      console.warn("合规制度检索不可用，继续执行规则与语义审查:", error instanceof Error ? error.message : error);
    }

    const policies: PolicyChunk[] = policyResponse?.results ?? [];
    const timeoutController = new AbortController();
    const timeout = setTimeout(() => timeoutController.abort(new Error("compliance semantic review timeout")), this.appConfig.complianceReviewTimeoutMs);
    timeout.unref();
    const semanticSignal = signal
      ? AbortSignal.any([signal, timeoutController.signal])
      : timeoutController.signal;
    let semantic;
    try {
      semantic = await this.semanticReviewer.review(
        maskedRequest,
        this.ruleEngine.knownRuleIds(),
        policies,
        semanticSignal,
        this.ruleEngine.prohibitedTerms(),
      );
    } finally {
      clearTimeout(timeout);
    }
    if (signal?.aborted) signal.throwIfAborted();

    // 语义审查只看到等长脱敏文本；审计和前端使用原文本中的同一偏移恢复证据。
    semantic.findings = semantic.findings.map((finding) => {
      if (finding.evidence_start === undefined || finding.evidence_end === undefined) return finding;
      const originalEvidence = request.content.text.slice(finding.evidence_start, finding.evidence_end);
      return originalEvidence ? { ...finding, evidence: originalEvidence, evidence_verified: true } : finding;
    });

    const reviewId = `cr_${randomUUID()}`;
    const result = decideComplianceReview({
      request: maskedRequest,
      ruleSetVersion: this.ruleEngine.ruleSet.version,
      findings: ruleFindings,
      semantic,
      modelId: semantic.semantic_review_status === "skipped_no_api_key" || semantic.semantic_review_status === "skipped_disabled"
        ? "rules-only"
        : this.appConfig.model.id,
      policyEvidenceStatus,
      inputHash: createHash("sha256").update(JSON.stringify({
        content: maskedContent,
        context: maskedRequest.context ?? {},
        policy_snapshot: request.policy_snapshot ?? null,
      })).digest("hex"),
      latencyMs: performance.now() - startedAt,
      reviewId,
      createdAt: new Date().toISOString(),
    });

    try {
      this.auditStore.save(result, maskedRequest, maskedContent, maskedRequest.context ?? {});
    } catch (error) {
      throw new ComplianceError(`合规审查审计写入失败: ${error instanceof Error ? error.message : String(error)}`, 503);
    }
    return result;
  }

  getReview(reviewId: string): ComplianceReviewRecord | undefined {
    return this.auditStore.get(reviewId);
  }

  listReviews(limit = 20): ComplianceReviewRecord[] {
    return this.auditStore.list(limit);
  }

  recordHumanDecision(reviewId: string, decision: HumanReviewDecision): ComplianceReviewRecord {
    return this.auditStore.recordHumanDecision(reviewId, decision);
  }

  health(): Record<string, unknown> {
    return {
      status: "ok",
      rule_set_version: this.ruleEngine.ruleSet.version,
      rule_count: this.ruleEngine.ruleSet.rules.length,
      semantic_review_enabled: this.appConfig.complianceSemanticReview,
      semantic_api_key_configured: Boolean(this.appConfig.apiKey),
      audit_count: this.auditStore.count(),
      max_content_chars: this.appConfig.complianceMaxChars,
    };
  }
}
