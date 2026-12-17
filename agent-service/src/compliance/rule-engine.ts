import { readFileSync } from "node:fs";
import type {
  ComplianceContext,
  ComplianceFinding,
  ComplianceReviewRequest,
  ComplianceRule,
  ComplianceRuleSet,
  ComplianceScene,
  FindingSeverity,
} from "./types.js";

const INTERNAL_SEMANTIC_RULE_ID = "SEMANTIC_VIOLATION";

interface SearchableText {
  normalized: string;
  starts: number[];
  ends: number[];
}

function normalizeTerm(value: string): string {
  return value.toLowerCase().replace(/[\s*_\-·•，。！？、；：:,.!?;'"“”‘’（）()\[\]【】]/g, "");
}

/** Build a compact search string while retaining the original UTF-16 offsets. */
function buildSearchable(text: string): SearchableText {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let offset = 0;
  for (const char of Array.from(text)) {
    const start = offset;
    offset += char.length;
    if (/[\s*_\-·•，。！？、；：:,.!?;'"“”‘’（）()\[\]【】]/.test(char)) continue;
    chars.push(char.toLowerCase());
    starts.push(start);
    ends.push(offset);
  }
  return { normalized: chars.join(""), starts, ends };
}

function findTerm(text: string, term: string, searchable = buildSearchable(text)): { evidence: string; start: number; end: number } | undefined {
  const normalizedTerm = normalizeTerm(term);
  if (!normalizedTerm) return undefined;
  const index = searchable.normalized.indexOf(normalizedTerm);
  if (index < 0) return undefined;
  const start = searchable.starts[index];
  const end = searchable.ends[index + normalizedTerm.length - 1];
  if (start === undefined || end === undefined) return undefined;
  return { evidence: text.slice(start, end), start, end };
}

function findFirstTerm(
  text: string,
  terms: readonly string[],
  searchable = buildSearchable(text),
): { evidence: string; start: number; end: number } | undefined {
  for (const term of terms) {
    const found = findTerm(text, term, searchable);
    if (found) return found;
  }
  return undefined;
}

function hasAnyTerm(text: string, terms: readonly string[]): boolean {
  const searchable = buildSearchable(text);
  return terms.some((term) => findTerm(text, term, searchable) !== undefined);
}

export function riskRank(level: FindingSeverity): number {
  return { low: 1, medium: 2, high: 3, critical: 4 }[level];
}

export function maxSeverity(findings: readonly ComplianceFinding[]): FindingSeverity | undefined {
  let result: FindingSeverity | undefined;
  for (const finding of findings) {
    if (!result || riskRank(finding.severity) > riskRank(result)) result = finding.severity;
  }
  return result;
}

function contextText(context: ComplianceContext, field: string): string {
  const value = context[field];
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function contextHasValue(context: ComplianceContext, field: string): boolean {
  const value = context[field];
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.trim().length > 0;
  return value !== undefined && value !== null;
}

function contextScopeApplies(rule: ComplianceRule, context: ComplianceContext): boolean {
  return !rule.context_field || context[rule.context_field] === rule.context_equals;
}

function riskNumeric(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /^[CR](\d+)$/i.exec(value.trim());
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function findingFromRule(
  rule: ComplianceRule,
  evidence: string,
  reason: string,
  suggestion: string,
  start?: number,
  end?: number,
): ComplianceFinding {
  return {
    rule_id: rule.id,
    category: rule.category,
    severity: rule.severity,
    evidence,
    ...(start === undefined ? {} : { evidence_start: start }),
    ...(end === undefined ? {} : { evidence_end: end }),
    reason,
    policy_refs: rule.policy_refs ?? [],
    suggestion,
    confidence: 0.95,
    source: "rule",
    evidence_verified: true,
  };
}

function ruleApplies(rule: ComplianceRule, scene: ComplianceScene): boolean {
  return rule.enabled !== false && rule.scenes.includes(scene);
}

export class ComplianceRuleEngine {
  readonly ruleSet: ComplianceRuleSet;
  private readonly rulesById: Map<string, ComplianceRule>;

  constructor(ruleSet: ComplianceRuleSet) {
    if (!ruleSet.version || !Array.isArray(ruleSet.rules)) throw new Error("合规规则集格式无效");
    this.ruleSet = ruleSet;
    this.rulesById = new Map(ruleSet.rules.map((rule) => [rule.id, rule]));
  }

  static fromFile(path: string): ComplianceRuleEngine {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      throw new Error(`无法加载合规规则 ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return new ComplianceRuleEngine(parsed as ComplianceRuleSet);
  }

  getRule(ruleId: string): ComplianceRule | undefined {
    return this.rulesById.get(ruleId);
  }

  knownRuleIds(): string[] {
    return [...this.rulesById.keys()];
  }

  prohibitedTerms(): string[] {
    return this.ruleSet.rules
      .filter((rule) => rule.enabled !== false && rule.type === "prohibited_phrase")
      .flatMap((rule) => rule.terms ?? []);
  }

  evaluate(request: ComplianceReviewRequest): ComplianceFinding[] {
    const text = request.content.text ?? "";
    const context = request.context ?? {};
    const findings: ComplianceFinding[] = [];
    const searchable = buildSearchable(text);

    for (const rule of this.ruleSet.rules) {
      if (!ruleApplies(rule, request.scene)) continue;

      if (rule.type === "prohibited_phrase") {
        const found = findFirstTerm(text, rule.terms ?? []);
        if (found) findings.push(findingFromRule(rule, found.evidence, rule.reason, rule.suggestion, found.start, found.end));
        continue;
      }

      if (rule.type === "regex") {
        for (const pattern of rule.patterns ?? []) {
          let regex: RegExp;
          try {
            regex = new RegExp(pattern, "gu");
          } catch {
            continue;
          }
          const match = regex.exec(text);
          if (!match) continue;
          const start = match.index;
          const end = start + match[0].length;
          if (end > start) findings.push(findingFromRule(rule, match[0], rule.reason, rule.suggestion, start, end));
          break;
        }
        continue;
      }

      if (rule.type === "required_disclosure") {
        const trigger = findFirstTerm(text, rule.when_any ?? []);
        if (!trigger) continue;
        const missing: string[] = [];
        if (rule.required_any?.length && !hasAnyTerm(text, rule.required_any)) missing.push(rule.required_any.join("/"));
        for (const term of rule.required_all ?? []) {
          if (!hasAnyTerm(text, [term])) missing.push(term);
        }
        for (const group of rule.required_groups ?? []) {
          if (!hasAnyTerm(text, group)) missing.push(group.join("/"));
        }
        if (!missing.length) continue;
        findings.push(findingFromRule(
          rule,
          trigger.evidence,
          `${rule.reason} 缺少: ${missing.join("、")}。`,
          rule.suggestion,
          trigger.start,
          trigger.end,
        ));
        continue;
      }

      if (rule.type === "context_requirement") {
        if (!contextScopeApplies(rule, context)) continue;
        const trigger = rule.when_any?.length
          ? findFirstTerm(text, rule.when_any, searchable)
          : text.length ? { evidence: text.slice(0, 1), start: 0, end: 1 } : undefined;
        if (!trigger) continue;
        if (rule.requires_security_reference) {
          const namedSecurity = contextText(context, "security_identifier");
          if (!namedSecurity || !findTerm(text, namedSecurity, searchable)) continue;
        }
        const requiredValues = rule.required_context_values ?? {};
        const requiredValueFields = Object.keys(requiredValues);
        const missing = (rule.required_context ?? []).filter((field) => !contextHasValue(context, field));
        for (const field of requiredValueFields) {
          if (!requiredValues[field]?.includes(context[field] as string | number | boolean)) missing.push(field);
        }
        if (missing.length === 0) continue;
        findings.push(findingFromRule(
          rule,
          trigger.evidence,
          `${rule.reason} 缺少字段: ${missing.join(", ")}。`,
          rule.suggestion,
          trigger.start,
          trigger.end,
        ));
        continue;
      }

      if (rule.type === "context_prohibition") {
        if (!contextScopeApplies(rule, context)) continue;
        const found = findFirstTerm(text, rule.when_any ?? [], searchable);
        if (!found) continue;
        if (rule.requires_security_reference) {
          const namedSecurity = contextText(context, "security_identifier");
          if (!namedSecurity || !findTerm(text, namedSecurity, searchable)) continue;
        }
        findings.push(findingFromRule(rule, found.evidence, rule.reason, rule.suggestion, found.start, found.end));
        continue;
      }

      if (rule.type === "suitability") {
        const clientRisk = riskNumeric(contextText(context, "client_risk_level"));
        const productRisk = riskNumeric(contextText(context, "product_risk_level"));
        if (clientRisk === undefined || productRisk === undefined || clientRisk >= productRisk) continue;
        findings.push(findingFromRule(
          rule,
          `客户风险等级 ${contextText(context, "client_risk_level")} 低于产品风险等级 ${contextText(context, "product_risk_level")}`,
          rule.reason,
          rule.suggestion,
        ));
        continue;
      }

      if (rule.type === "suitability_required") {
        const trigger = findFirstTerm(text, rule.when_any ?? []);
        if (!trigger) continue;
        if (context.suitability_completed === true) continue;
        findings.push(findingFromRule(
          rule,
          trigger.evidence,
          rule.reason,
          rule.suggestion,
          trigger.start,
          trigger.end,
        ));
      }
    }

    return this.dedupe(findings);
  }

  private dedupe(findings: ComplianceFinding[]): ComplianceFinding[] {
    const seen = new Set<string>();
    return findings.filter((finding) => {
      const key = `${finding.rule_id}:${finding.evidence_start ?? "x"}:${finding.evidence}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
}

export { INTERNAL_SEMANTIC_RULE_ID };
