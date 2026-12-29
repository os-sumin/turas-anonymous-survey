import crypto from "crypto";
import type { ShowIfCondition, ShowIfRule, SurveyConfig, SurveyQuestion, SurveySection, UploadedFile } from "./types";

export const DEFAULT_MAX_SIZE_MB = 20;
export const HARD_MAX_SIZE_MB = 100;

/** 시간대가 없는 일시("2027-01-29T23:59")는 서버 시간대와 무관하게 한국시간으로 읽는다. */
export function parseEndAt(value?: string): Date | null {
  const text = value?.trim();
  if (!text) return null;
  const withoutZone = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text);
  const date = new Date(withoutZone ? `${text.replace(" ", "T")}+09:00` : text);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * 응답 화면 표시와 응답 종료 판정에 함께 쓰는 마감일시.
 * 설문에 저장된 값이 우선이고, SURVEY_END_AT은 마감일시가 없는 설문에만 적용한다.
 */
export function getEffectiveEndAt(config: SurveyConfig): string | undefined {
  const end = parseEndAt(config.endAt) || parseEndAt(process.env.SURVEY_END_AT);
  return end?.toISOString();
}

export function isSurveyClosed(config: SurveyConfig): boolean {
  if (config.archived) return true;
  const endAt = getEffectiveEndAt(config);
  if (!endAt) return false;
  return Date.now() > new Date(endAt).getTime();
}

export function flattenQuestions(config: SurveyConfig): SurveyQuestion[] {
  return config.sections.flatMap((section) => section.questions);
}

/** 기타 항목 라벨 (기본 "기타") */
export function otherLabelOf(question: SurveyQuestion): string {
  return question.otherLabel?.trim() || "기타";
}

/** 값이 "기타" 또는 "기타: 내용" 형태인지 */
export function isOtherValue(value: string, label: string): boolean {
  return value === label || value.startsWith(`${label}: `);
}

/** 구버전 단일 조건을 포함해 항상 규칙 배열로 읽는다. */
export function getConditionRules(cond: ShowIfCondition | undefined): ShowIfRule[] {
  if (!cond) return [];
  if (Array.isArray(cond.rules) && cond.rules.length > 0) {
    return cond.rules.map((rule) => ({
      questionId: String(rule?.questionId || ""),
      values: Array.isArray(rule?.values) ? rule.values.map(String) : []
    }));
  }
  if (cond.questionId) {
    return [{
      questionId: String(cond.questionId),
      values: Array.isArray(cond.values) ? cond.values.map(String) : []
    }];
  }
  return [];
}

export function getConditionOperator(cond: ShowIfCondition | undefined): "any" | "all" {
  return cond?.operator === "all" ? "all" : "any";
}

/** 조건이 없으면 항상 표시. 규칙 내부 선택지는 OR, 규칙 사이는 any(OR) 또는 all(AND)로 평가한다. */
export function isConditionMet(cond: ShowIfCondition | undefined, answers: Record<string, unknown>): boolean {
  const rules = getConditionRules(cond).filter((rule) => rule.questionId && rule.values.length > 0);
  if (rules.length === 0) return true;

  const matchesRule = (rule: ShowIfRule) => {
    const raw = answers[rule.questionId];
    const matches = (v: unknown) => {
      const s = String(v ?? "");
      return rule.values.some((target) => s === target || s.startsWith(`${target}: `));
    };
    if (Array.isArray(raw)) return raw.some(matches);
    return matches(raw);
  };

  if (getConditionOperator(cond) === "all") return rules.every(matchesRule);
  return rules.some(matchesRule);
}

export function isQuestionVisible(question: SurveyQuestion, answers: Record<string, unknown>): boolean {
  return isConditionMet(question.showIf, answers);
}

export function isSectionVisible(section: SurveySection, answers: Record<string, unknown>): boolean {
  return isConditionMet(section.showIf, answers);
}

/**
 * 섹션을 앞에서부터 평가한다. 앞에서 숨겨진 섹션·문항의 예전 응답은
 * 뒤 섹션의 조건을 만족시키는 데 사용하지 않아 중첩 분기도 안전하게 처리한다.
 */
function evaluateVisibility(config: SurveyConfig, answers: Record<string, unknown>): {
  sections: SurveySection[];
  questionIds: Set<string>;
} {
  const effectiveAnswers = { ...answers };
  const sections: SurveySection[] = [];
  const questionIds = new Set<string>();

  for (const section of config.sections) {
    if (!isSectionVisible(section, effectiveAnswers)) {
      for (const question of section.questions) delete effectiveAnswers[question.id];
      continue;
    }
    sections.push(section);
    for (const question of section.questions) {
      if (isQuestionVisible(question, effectiveAnswers)) questionIds.add(question.id);
      else delete effectiveAnswers[question.id];
    }
  }

  return { sections, questionIds };
}

export function getVisibleSections(config: SurveyConfig, answers: Record<string, unknown>): SurveySection[] {
  return evaluateVisibility(config, answers).sections;
}

export function getVisibleQuestionIds(config: SurveyConfig, answers: Record<string, unknown>): Set<string> {
  return evaluateVisibility(config, answers).questionIds;
}

export function findQuestion(config: SurveyConfig, questionId: string): SurveyQuestion | null {
  return flattenQuestions(config).find((q) => q.id === questionId) ?? null;
}

export function validateAnswers(
  config: SurveyConfig,
  rawAnswers: Record<string, unknown>,
  context?: { targetId?: string }
): { ok: true; answers: Record<string, unknown> } | { ok: false; message: string } {
  const clean: Record<string, unknown> = {};
  const visibleQuestionIds = getVisibleQuestionIds(config, rawAnswers);

  for (const question of flattenQuestions(config)) {
    // 안내·자료 블록은 화면에만 표시하고 응답 데이터에는 넣지 않는다.
    if (question.type === "info") continue;
    const value = rawAnswers[question.id];

    // 조건부 표시로 숨겨진 섹션·문항은 필수 검사와 응답 수집에서 제외한다.
    if (!visibleQuestionIds.has(question.id)) {
      if (question.type === "multiple" || question.type === "file") clean[question.id] = [];
      else if (question.type === "ranking" || question.type === "matrix" || question.type === "grid") clean[question.id] = {};
      else clean[question.id] = "";
      continue;
    }

    if (question.required && isEmptyAnswer(value)) {
      return { ok: false, message: `"${question.title}" 문항은 필수입니다.` };
    }

    if (isEmptyAnswer(value)) {
      if (question.type === "multiple" || question.type === "file") clean[question.id] = [];
      else if (question.type === "ranking" || question.type === "matrix" || question.type === "grid") clean[question.id] = {};
      else clean[question.id] = "";
      continue;
    }

    if (question.type === "single") {
      if (typeof value !== "string") return { ok: false, message: `"${question.title}" 응답 형식이 올바르지 않습니다.` };
      const label = otherLabelOf(question);
      const okOther = question.allowOther && isOtherValue(value, label);
      if (question.options && !question.options.includes(value) && !okOther) {
        return { ok: false, message: `"${question.title}" 선택지가 올바르지 않습니다.` };
      }
      clean[question.id] = value;
    }

    if (question.type === "multiple") {
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) return { ok: false, message: `"${question.title}" 응답 형식이 올바르지 않습니다.` };
      const label = otherLabelOf(question);
      const invalid = value.find(
        (v) => question.options && !question.options.includes(v) && !(question.allowOther && isOtherValue(v, label))
      );
      if (invalid) return { ok: false, message: `"${question.title}" 선택지가 올바르지 않습니다.` };
      const unique = Array.from(new Set(value));
      if (question.maxSelections && unique.length > question.maxSelections) {
        return { ok: false, message: `"${question.title}"은 최대 ${question.maxSelections}개까지 선택할 수 있습니다.` };
      }
      if (question.minSelections && unique.length > 0 && unique.length < question.minSelections) {
        return { ok: false, message: `"${question.title}"은 최소 ${question.minSelections}개를 선택해 주세요.` };
      }
      clean[question.id] = unique;
    }

    if (question.type === "ranking") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return { ok: false, message: `"${question.title}" 응답 형식이 올바르지 않습니다.` };
      }
      const entries = Object.entries(value as Record<string, unknown>);
      const rankCount = question.rankCount ?? 3;
      const allowedLabels = Array.from({ length: rankCount }, (_, i) => `${i + 1}순위`);
      const seen = new Set<string>();
      const ordered: Record<string, string> = {};
      for (const label of allowedLabels) {
        const picked = (value as Record<string, unknown>)[label];
        if (picked === undefined || picked === null || picked === "") continue;
        if (typeof picked !== "string") return { ok: false, message: `"${question.title}" 응답 형식이 올바르지 않습니다.` };
        if (question.options && !question.options.includes(picked)) return { ok: false, message: `"${question.title}" 선택지가 올바르지 않습니다.` };
        if (seen.has(picked)) return { ok: false, message: `"${question.title}"에서 같은 항목을 중복 선택할 수 없습니다.` };
        seen.add(picked);
        ordered[label] = picked;
      }
      const invalidLabel = entries.find(([label]) => !allowedLabels.includes(label));
      if (invalidLabel) return { ok: false, message: `"${question.title}" 순위 정보가 올바르지 않습니다.` };
      if (question.required && question.requireAllRanks) {
        const need = Math.min(rankCount, (question.options?.length ?? rankCount) || rankCount);
        if (Object.keys(ordered).length < need) {
          return { ok: false, message: `"${question.title}"의 모든 순위를 선택해 주세요.` };
        }
      }
      clean[question.id] = ordered;
    }

    if (question.type === "matrix") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return { ok: false, message: `"${question.title}" 응답 형식이 올바르지 않습니다.` };
      }
      const rows = question.rows ?? [];
      const columns = question.columns ?? [];
      const multiple = Boolean(question.matrixMultiple);
      const ordered: Record<string, string | string[]> = {};

      for (const [row, picked] of Object.entries(value as Record<string, unknown>)) {
        if (!rows.includes(row)) return { ok: false, message: `"${question.title}" 항목 정보가 올바르지 않습니다.` };

        if (multiple) {
          if (picked === undefined || picked === null) continue;
          if (!Array.isArray(picked) || !picked.every((v) => typeof v === "string")) {
            return { ok: false, message: `"${question.title}" 응답 형식이 올바르지 않습니다.` };
          }
          const unique = Array.from(new Set(picked));
          const invalid = unique.find((v) => !columns.includes(v));
          if (invalid) return { ok: false, message: `"${question.title}" 선택지가 올바르지 않습니다.` };
          if (unique.length > 0) ordered[row] = unique;
        } else {
          if (picked === undefined || picked === null || picked === "") continue;
          if (typeof picked !== "string" || !columns.includes(picked)) {
            return { ok: false, message: `"${question.title}" 선택지가 올바르지 않습니다.` };
          }
          ordered[row] = picked;
        }
      }

      if (question.required) {
        const answered = rows.filter((row) => {
          const cell = ordered[row];
          return Array.isArray(cell) ? cell.length > 0 : Boolean(cell);
        });
        if (question.allowRowSkip) {
          if (answered.length === 0) return { ok: false, message: `"${question.title}"에서 최소 한 개는 선택해 주세요.` };
        } else if (answered.length < rows.length) {
          return { ok: false, message: `"${question.title}"의 모든 항목에 답해 주세요.` };
        }
      }

      // 행 순서대로 재정렬
      const sorted: Record<string, string | string[]> = {};
      for (const row of rows) if (ordered[row] !== undefined) sorted[row] = ordered[row];
      clean[question.id] = sorted;
    }

    if (question.type === "grid") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return { ok: false, message: `"${question.title}" 응답 형식이 올바르지 않습니다.` };
      }
      const rows = question.rows ?? [];
      const cols = question.gridColumns ?? [];
      const colByLabel = new Map(cols.map((c) => [c.label, c]));
      const cleanGrid: Record<string, Record<string, string>> = {};
      let filledCells = 0;

      for (const [row, rowVal] of Object.entries(value as Record<string, unknown>)) {
        if (!rows.includes(row)) return { ok: false, message: `"${question.title}" 항목 정보가 올바르지 않습니다.` };
        if (rowVal === undefined || rowVal === null) continue;
        if (typeof rowVal !== "object" || Array.isArray(rowVal)) {
          return { ok: false, message: `"${question.title}" 응답 형식이 올바르지 않습니다.` };
        }
        const cleanRow: Record<string, string> = {};
        for (const [colLabel, cell] of Object.entries(rowVal as Record<string, unknown>)) {
          const col = colByLabel.get(colLabel);
          if (!col) return { ok: false, message: `"${question.title}" 열 정보가 올바르지 않습니다.` };
          if (cell === undefined || cell === null || String(cell).trim() === "") continue;
          const text = String(cell).trim();
          if (col.type === "select" && col.options && !col.options.includes(text)) {
            return { ok: false, message: `"${question.title}" 선택지가 올바르지 않습니다.` };
          }
          if (col.type === "number" && !Number.isFinite(Number(text))) {
            return { ok: false, message: `"${question.title}"의 "${col.label}"에는 숫자를 입력해 주세요.` };
          }
          cleanRow[colLabel] = text;
          filledCells += 1;
        }
        if (Object.keys(cleanRow).length > 0) cleanGrid[row] = cleanRow;
      }

      if (question.required && filledCells === 0) {
        return { ok: false, message: `"${question.title}" 문항을 입력해 주세요.` };
      }
      if (question.required && question.requireAllCells && cols.length > 0) {
        const incomplete = rows.some((row) => Object.keys(cleanGrid[row] || {}).length < cols.length);
        if (incomplete) {
          return { ok: false, message: `"${question.title}"의 모든 칸을 입력해 주세요.` };
        }
      }

      // 행 순서대로 재정렬
      const sortedGrid: Record<string, Record<string, string>> = {};
      for (const row of rows) if (cleanGrid[row]) sortedGrid[row] = cleanGrid[row];
      clean[question.id] = sortedGrid;
    }

    if (question.type === "number") {
      const numberValue = Number(value);
      if (!Number.isFinite(numberValue)) return { ok: false, message: `"${question.title}"에는 숫자를 입력해 주세요.` };
      clean[question.id] = numberValue;
    }

    if (question.type === "scale") {
      const numberValue = Number(value);
      const min = question.min ?? 1;
      const max = question.max ?? 5;
      if (!Number.isInteger(numberValue) || numberValue < min || numberValue > max) {
        return { ok: false, message: `"${question.title}" 응답 범위가 올바르지 않습니다.` };
      }
      clean[question.id] = numberValue;
    }

    if (question.type === "text" || question.type === "textarea") {
      if (typeof value !== "string") return { ok: false, message: `"${question.title}" 응답 형식이 올바르지 않습니다.` };
      clean[question.id] = value.trim().slice(0, question.type === "textarea" ? 3000 : 500);
    }

    if (question.type === "file") {
      const result = validateFileAnswer(config, question, value, context?.targetId);
      if (!result.ok) return result;
      clean[question.id] = result.files;
    }
  }

  return { ok: true, answers: clean };
}

function validateFileAnswer(
  config: SurveyConfig,
  question: SurveyQuestion,
  value: unknown,
  targetId?: string
): { ok: true; files: UploadedFile[] } | { ok: false; message: string } {
  if (!Array.isArray(value)) {
    return { ok: false, message: `"${question.title}" 첨부 형식이 올바르지 않습니다.` };
  }

  const maxFiles = question.maxFiles ?? 1;
  if (value.length > maxFiles) {
    return { ok: false, message: `"${question.title}"에는 최대 ${maxFiles}개까지 첨부할 수 있습니다.` };
  }

  const files: UploadedFile[] = [];
  const expectedPrefix = targetId
    ? `uploads/${config.id}/${targetId}/${question.id}/`
    : `uploads/${config.id}/${question.id}/`;

  for (const item of value) {
    const file = item as Partial<UploadedFile>;

    if (typeof file?.path !== "string" || typeof file?.name !== "string" || typeof file?.size !== "number") {
      return { ok: false, message: `"${question.title}" 첨부 정보가 올바르지 않습니다.` };
    }

    // 클라이언트가 임의 경로를 보내지 못하도록 경로 검증
    if (!file.path.startsWith(expectedPrefix) || file.path.includes("..")) {
      return { ok: false, message: `"${question.title}" 첨부 경로가 올바르지 않습니다.` };
    }

    const limitMB = Math.min(question.maxSizeMB ?? DEFAULT_MAX_SIZE_MB, HARD_MAX_SIZE_MB);
    if (file.size > limitMB * 1024 * 1024) {
      return { ok: false, message: `"${question.title}" 첨부 용량은 ${limitMB}MB를 초과할 수 없습니다.` };
    }

    if (!isAllowedExtension(file.name, question.accept)) {
      return {
        ok: false,
        message: `"${question.title}"에는 ${(question.accept || []).join(", ")} 형식만 첨부할 수 있습니다.`
      };
    }

    files.push({
      path: file.path,
      name: file.name.slice(0, 300),
      size: file.size,
      type: typeof file.type === "string" ? file.type.slice(0, 200) : undefined
    });
  }

  return { ok: true, files };
}

export function isAllowedExtension(filename: string, accept?: string[]): boolean {
  if (!accept || accept.length === 0) return true;
  const lower = filename.toLowerCase();
  return accept.some((ext) => lower.endsWith(ext.toLowerCase().trim()));
}

/** 저장 경로에 쓸 수 있도록 파일명 정리 */
export function sanitizeFilename(filename: string): string {
  return filename
    .replace(/[\\/]/g, "_")
    .replace(/[\x00-\x1f]/g, "")
    .replace(/\s+/g, "_")
    .slice(-120);
}

function isEmptyAnswer(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string" && value.trim() === "") return true;
  if (Array.isArray(value) && value.length === 0) return true;
  // 순위·행렬 답변(객체)이 비어 있는 경우
  if (typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length === 0) return true;
  return false;
}

export function shouldIncludeTokenHash(): boolean {
  return process.env.ALLOW_RESPONSE_TOKEN_HASH === "true";
}

export function hashToken(token: string): string | null {
  const secret = process.env.TOKEN_HASH_SECRET;
  if (!secret || !token) return null;
  return crypto.createHmac("sha256", secret).update(token).digest("hex");
}

/**
 * 이전 배포본에 남아 있을 수 있는 응답 수정 API의 빌드 호환용 함수.
 * 새 화면에서는 수정 코드와 QR을 발급하거나 노출하지 않는다.
 */
export function hashEditCode(code: string): string | null {
  const secret = process.env.TOKEN_HASH_SECRET;
  if (!secret || !code) return null;
  return crypto.createHmac("sha256", secret).update(`legacy-edit-code:${code}`).digest("hex");
}
