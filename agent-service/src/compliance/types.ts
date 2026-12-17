export type ComplianceScene = "marketing_material" | "advisor_reply";

export type ComplianceMode = "off" | "monitor" | "enforce";

export type ReviewDecision = "pass" | "revise" | "manual_review" | "block";

export type ComplianceRiskLevel = "low" | "medium" | "high" | "critical";

export type FindingSeverity = "low" | "medium" | "high" | "critical";

export type ComplianceRuleType =
  | "prohibited_phrase"
  | "regex"
  | "required_disclosure"
  | "context_requirement"
  | "context_prohibition"
  | "suitability"
  | "suitability_required";

export interface CompliancePolicyRef {
  doc_id: string;
  title: string;
  article?: string;
  version: string;
}

export interface ComplianceRule {
  id: string;
  name: string;
  category: string;
  severity: FindingSeverity;
  scenes: ComplianceScene[];
  type: ComplianceRuleType;
  enabled?: boolean;
  terms?: string[];
  patterns?: string[];
  when_any?: string[];
  required_any?: string[];
  required_all?: string[];
  required_groups?: string[][];
  required_context?: string[];
  required_context_values?: Record<string, Array<string | number | boolean>>;
  requires_security_reference?: boolean;
  context_field?: string;
  context_equals?: string | number | boolean;
  reason: string;
  suggestion: string;
  policy_refs?: CompliancePolicyRef[];
}

export interface ComplianceRuleSet {
  version: string;
  description?: string;
  rules: ComplianceRule[];
}

export interface ComplianceFinding {
  rule_id: string;
  category: string;
  severity: FindingSeverity;
  evidence: string;
  evidence_start?: number;
  evidence_end?: number;
  reason: string;
  policy_refs: CompliancePolicyRef[];
  suggestion: string;
  confidence: number;
  source: "rule" | "llm";
  evidence_verified?: boolean;
}

export interface ComplianceContext {
  channel?: string;
  security_identifier?: string;
  advisor_qualification_status?: "verified" | "unverified" | "unknown";
  security_conflict_status?: "identified" | "clear" | "unknown";
  product_type?: string;
  product_risk_level?: string;
  client_risk_level?: string;
  suitability_completed?: boolean;
  advisor_license_no?: string;
  advice_record_id?: string;
  institution_name?: string;
  target_audience?: string;
  policy_as_of?: string;
  user_message?: string;
  conversation_id?: string;
  [key: string]: unknown;
}

export interface ComplianceReviewRequest {
  scene: ComplianceScene;
  content: {
    title?: string;
    text: string;
  };
  context?: ComplianceContext;
  policy_snapshot?: string;
}

export interface PolicyChunk {
  id: string;
  title: string;
  content: string;
  score: number;
  chunk?: number;
  metadata?: Record<string, unknown>;
  fallback?: boolean;
}

export interface CompliancePolicySearchResponse {
  query: string;
  results: PolicyChunk[];
  reranked: boolean;
  cached?: boolean;
  policy_filters?: Record<string, string | undefined>;
}

export type SemanticReviewStatus =
  | "completed"
  | "skipped_no_api_key"
  | "skipped_disabled"
  | "failed"
  | "timeout";

export interface SemanticReviewOutput {
  findings: ComplianceFinding[];
  missing_disclosures: string[];
  suggested_revision?: string;
  risk_level?: ComplianceRiskLevel;
  semantic_review_status: SemanticReviewStatus;
  error?: string;
}

export interface ComplianceReviewResult {
  review_id: string;
  scene: ComplianceScene;
  decision: ReviewDecision;
  risk_level: ComplianceRiskLevel;
  findings: ComplianceFinding[];
  missing_disclosures: string[];
  suggested_revision?: string;
  requires_human_review: boolean;
  auto_publish_allowed: boolean;
  policy_version: string;
  rule_set_version: string;
  model_id: string;
  semantic_review_status: SemanticReviewStatus;
  policy_evidence_status: "available" | "empty" | "unavailable";
  input_hash: string;
  latency_ms: number;
  summary: string;
  created_at: string;
}

export interface ComplianceReviewRecord extends ComplianceReviewResult {
  content_title?: string;
  masked_content: string;
  context: ComplianceContext;
  human_decision?: HumanReviewDecision;
}

export interface HumanReviewDecision {
  decision: "approved" | "rejected" | "revise_requested";
  reviewer_id: string;
  comment?: string;
  decided_at: string;
}

export interface StoredComplianceReview {
  review: ComplianceReviewResult;
  request: ComplianceReviewRequest;
  masked_content: string;
  context: ComplianceContext;
  created_at: string;
}

export class ComplianceError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "ComplianceError";
  }
}

export interface ComplianceServiceLike {
  review(request: ComplianceReviewRequest, signal?: AbortSignal): Promise<ComplianceReviewResult>;
  getReview(reviewId: string): ComplianceReviewRecord | undefined;
  listReviews(limit?: number): ComplianceReviewRecord[];
  recordHumanDecision(reviewId: string, decision: HumanReviewDecision): ComplianceReviewRecord;
  health(): Record<string, unknown>;
}
