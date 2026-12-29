import type {
  PersonalizationBlock,
  PersonalizationFieldConfig,
  PersonalizationSource,
  SurveyConfig,
  SurveyTarget,
  SurveyTargetSnapshot
} from "./types";

export const COMPANY_CORRECTIONS_ID = "keiti_1_1_corrections";
export const CONTRACT_MATCH_ID = "keiti_1_3_match";
export const CONTRACT_CORRECTION_ID = "keiti_1_3_correction";
/** 계약정보 블록에서 비어 있는 필수 항목에 응답자가 입력한 값 (항목 key → 값) */
export const CONTRACT_INPUTS_ID = "keiti_1_3_inputs";

export const DEFAULT_HELD_INFO_LABEL = "KEITI 보유 정보";
export const HELD_INFO_LABEL_MAX = 40;
const EMPTY_INPUT_PROMPT = "정보를 입력해 주세요";

export const COMPANY_FIELDS = [
  { key: "name", label: "기업명", header: "기업명" },
  { key: "businessNumber", label: "사업자등록번호", header: "사업자등록번호" },
  { key: "representative", label: "대표자명", header: "대표자명" },
  { key: "region", label: "소재지(시·도)", header: "소재지(시·도)" },
  { key: "size", label: "기업규모", header: "기업규모" },
  { key: "industry", label: "주요 업종", header: "주요업종" }
] as const;

export const CONTRACT_FIELDS = [
  { key: "projectName", label: "연구개발과제명", header: "연구개발과제명" },
  { key: "transferInstitution", label: "기술이전기관(연구기관)", header: "기술이전기관(연구기관)" },
  { key: "contractName", label: "기술실시계약명", header: "기술실시계약명" },
  { key: "signedAt", label: "계약 체결일", header: "계약체결일" },
  { key: "periodStart", label: "실시 시작일", header: "실시 시작일" },
  { key: "periodEnd", label: "실시 종료일", header: "실시 종료일" },
  { key: "amount", label: "계약금액(기술료)", header: "계약금액(기술료)" }
] as const;

export const CONTRACT_MATCH_OPTIONS = [
  "모두 일치",
  "일부 정보가 다름",
  "확인이 어려움"
] as const;

export type CompanyCorrectionKey = (typeof COMPANY_FIELDS)[number]["key"];

export type PersonalizationFieldDefinition =
  | (typeof COMPANY_FIELDS)[number]
  | (typeof CONTRACT_FIELDS)[number];

type ValidationResult =
  | { ok: true; answers: Record<string, unknown> }
  | { ok: false; message: string; source: PersonalizationSource; fieldKey?: string };

const DEFAULT_TITLES: Record<PersonalizationSource, string> = {
  company: "1-1. 아래 기업정보가 귀사와 일치합니까? 다른 내용이 있으면 정정하여 작성해주십시오.",
  contract: "1-3. 아래 기술실시계약 정보가 계약서와 일치합니까?"
};

export function fieldCatalog(source: PersonalizationSource): readonly PersonalizationFieldDefinition[] {
  return source === "company" ? COMPANY_FIELDS : CONTRACT_FIELDS;
}

export function sourceLabel(source: PersonalizationSource): string {
  return source === "company" ? "기업정보" : "기술실시계약 정보";
}

export function makePersonalizationBlock(
  source: PersonalizationSource,
  config: Pick<SurveyConfig, "sections">
): PersonalizationBlock {
  const firstSection = config.sections[0];
  const firstQuestion = firstSection?.questions[0];
  return {
    id: source === "company" ? "company_verification" : "contract_verification",
    source,
    title: DEFAULT_TITLES[source],
    sectionId: firstSection?.id,
    position: source === "company" ? "before_first" : firstQuestion ? "after_question" : "after_last",
    afterQuestionId: source === "contract" ? firstQuestion?.id : undefined,
    fields: fieldCatalog(source).map((field) => ({
      key: field.key,
      label: field.label,
      visible: true
    })),
    matchOptions: source === "contract" ? [...CONTRACT_MATCH_OPTIONS] : undefined,
    correctionPrompt: source === "contract" ? "다른 정보가 있는 경우 정확한 내용을 입력해 주세요." : undefined
  };
}

export function makeDefaultPersonalizationBlocks(
  config: Pick<SurveyConfig, "sections">
): PersonalizationBlock[] {
  return [makePersonalizationBlock("company", config), makePersonalizationBlock("contract", config)];
}

/** 구버전의 companyVerification/contractVerification 설정도 새 블록 구조로 읽는다. */
export function getPersonalizationBlocks(config: SurveyConfig): PersonalizationBlock[] {
  if (!config.personalization?.enabled) return [];
  const stored = config.personalization?.blocks;
  if (Array.isArray(stored) && stored.length > 0) {
    return stored
      .filter((block) => block && (block.source === "company" || block.source === "contract"))
      .map((block) => normalizeBlock(block, config));
  }

  const result: PersonalizationBlock[] = [];
  if (config.personalization?.companyVerification !== false) {
    result.push(makePersonalizationBlock("company", config));
  }
  if (config.personalization?.contractVerification !== false) {
    const block = makePersonalizationBlock("contract", config);
    if (config.personalization?.contractAfterQuestionId) {
      block.position = "after_question";
      block.afterQuestionId = config.personalization.contractAfterQuestionId;
    }
    result.push(block);
  }
  return result;
}

function normalizeBlock(block: PersonalizationBlock, config: SurveyConfig): PersonalizationBlock {
  const dynamicFields = (block.fields || []).filter((field) => Boolean(field?.sourceHeader));
  if (config.personalization?.excelSchema) {
    return normalizeBlockPlacement({
      ...block,
      fields: dynamicFields.map((field) => ({
        key: String(field.key),
        label: String(field.label || field.sourceHeader).trim() || String(field.sourceHeader),
        visible: field.visible === true,
        sourceHeader: String(field.sourceHeader),
        missing: field.missing === true,
        required: field.required === true
      }))
    }, config);
  }
  const catalog = fieldCatalog(block.source);
  const known = new Map<string, PersonalizationFieldDefinition>(catalog.map((field) => [field.key, field]));
  const saved = Array.isArray(block.fields) ? block.fields : [];
  const normalized: PersonalizationFieldConfig[] = [];
  const used = new Set<string>();

  for (const field of saved) {
    const definition = known.get(field.key);
    if (!definition || used.has(field.key)) continue;
    used.add(field.key);
    normalized.push({
      key: field.key,
      label: String(field.label || definition.label).trim() || definition.label,
      visible: field.visible !== false,
      required: field.required === true
    });
  }
  for (const definition of catalog) {
    if (used.has(definition.key)) continue;
    normalized.push({ key: definition.key, label: definition.label, visible: false });
  }

  return normalizeBlockPlacement({ ...block, fields: normalized }, config);
}

function normalizeBlockPlacement(block: PersonalizationBlock, config: SurveyConfig): PersonalizationBlock {
  const firstSectionId = config.sections[0]?.id;
  const validSectionId = config.sections.some((section) => section.id === block.sectionId)
    ? block.sectionId
    : firstSectionId;
  return {
    ...block,
    id: String(block.id || `${block.source}_verification`),
    title: String(block.title || DEFAULT_TITLES[block.source]),
    sectionId: validSectionId,
    position: ["before_first", "after_question", "after_last"].includes(block.position)
      ? block.position
      : "after_last",
    fields: block.fields,
    matchOptions: block.source === "contract" ? normalizeMatchOptions(block.matchOptions) : undefined,
    correctionPrompt: block.source === "contract"
      ? String(block.correctionPrompt || "다른 정보가 있는 경우 정확한 내용을 입력해 주세요.")
      : undefined
  };
}

export function contractMatchOptions(block?: PersonalizationBlock): string[] {
  return normalizeMatchOptions(block?.matchOptions);
}

function normalizeMatchOptions(options?: string[]): string[] {
  const cleaned = Array.isArray(options)
    ? Array.from(new Set(options.map((value) => String(value).trim()).filter(Boolean))).slice(0, 12)
    : [];
  return cleaned.length >= 2 ? cleaned : [...CONTRACT_MATCH_OPTIONS];
}

export function visibleBlockFields(block: PersonalizationBlock): Array<PersonalizationFieldConfig & { header: string }> {
  const headers = new Map<string, string>(fieldCatalog(block.source).map((field) => [field.key, field.header]));
  return block.fields
    .filter((field) => field.visible && !field.missing && (Boolean(field.sourceHeader) || headers.has(field.key)))
    .map((field) => ({ ...field, header: field.sourceHeader || headers.get(field.key)! }));
}

export function blocksForSection(config: SurveyConfig, sectionId: string): PersonalizationBlock[] {
  const firstSectionId = config.sections[0]?.id;
  return getPersonalizationBlocks(config).filter((block) => (block.sectionId || firstSectionId) === sectionId);
}

export function targetFieldValue(
  target: SurveyTarget | SurveyTargetSnapshot,
  source: PersonalizationSource,
  key: string,
  sourceHeader?: string
): string | number | null {
  if (target.sourceData && Object.prototype.hasOwnProperty.call(target.sourceData, key)) {
    const dynamicValue = target.sourceData[key];
    if (dynamicValue !== null && dynamicValue !== undefined && String(dynamicValue).trim() !== "") return dynamicValue;
  }
  const fallbackKey = fixedFieldKey(source, sourceHeader || key);
  if (fallbackKey === "projectId") return target.projectId;
  if (fallbackKey === "contractId") return target.contractId;
  const record = source === "company" ? target.company : target.contract;
  const value = (record as unknown as Record<string, string | number | null>)[fallbackKey];
  return value === undefined ? "" : value;
}

function fixedFieldKey(source: PersonalizationSource, value: string): string {
  const header = value.replace(/\s+/g, "").replace(/[·ㆍ]/g, "").toLowerCase();
  const companyAliases: Record<string, string> = {
    기업명: "name", 기술실시기업: "name", 실시기업: "name", 사업자등록번호: "businessNumber", 대표자명: "representative",
    "소재지(시도)": "region", 소재지: "region", 기업규모: "size", 주요업종: "industry", 업종: "industry"
  };
  const contractAliases: Record<string, string> = {
    과제번호: "projectId", 과제id: "projectId", 계약id: "contractId", 계약번호: "contractId",
    연구개발과제명: "projectName", 과제명: "projectName", "기술이전기관(연구기관)": "transferInstitution",
    "비영리기관/기술보유기관": "transferInstitution", 기술실시계약명: "contractName", 계약명: "contractName",
    계약체결일: "signedAt", "계약일_최종": "signedAt", 실시시작일: "periodStart", 실시종료일: "periodEnd",
    "계약금액(기술료)": "amount", 계약금액: "amount", "계약금액_최종": "amount"
  };
  return (source === "company" ? companyAliases[header] : contractAliases[header]) || value;
}

export function isHeldValueEmpty(value: string | number | null | undefined): boolean {
  return value === null || value === undefined || String(value).trim() === "";
}

/** 설문에 입력해 둔 확인표 문구. 입력하지 않은 설문은 빈 문자열 */
function customHeldInfoLabel(config: SurveyConfig): string {
  return String(config.personalization?.heldInfoLabel || "").trim();
}

/** 확인표 가운데 열 머리글 */
export function heldInfoLabel(config: SurveyConfig): string {
  return customHeldInfoLabel(config) || DEFAULT_HELD_INFO_LABEL;
}

/** 응답 엑셀에서 보유정보 열·값 앞에 붙이는 문구. 문구를 입력하지 않은 설문은 기존 이름을 유지한다. */
export function heldInfoExportLabel(config: SurveyConfig): string {
  return customHeldInfoLabel(config) || "KEITI 보유";
}

function hasRequiredFields(config: SurveyConfig): boolean {
  return getPersonalizationBlocks(config).some((block) => visibleBlockFields(block).some((field) => field.required));
}

/** 필수로 지정한 항목인데 이 조사대상의 보유정보가 비어 있어, 응답자가 반드시 입력해야 하는지 */
export function isFieldInputRequired(
  target: SurveyTarget | SurveyTargetSnapshot,
  source: PersonalizationSource,
  field: PersonalizationFieldConfig & { header: string }
): boolean {
  return Boolean(field.required) && isHeldValueEmpty(targetFieldValue(target, source, field.key, field.header));
}

/** 정정 칸 안내. 필수 항목을 정한 설문에서만 빈 항목의 안내를 바꾼다. */
export function correctionPlaceholder(config: SurveyConfig, heldValue: string | number | null): string {
  return hasRequiredFields(config) && isHeldValueEmpty(heldValue) ? EMPTY_INPUT_PROMPT : "다른 경우에만 입력";
}

/** 확인표 아래 안내문 */
export function verificationHint(config: SurveyConfig): string {
  if (hasRequiredFields(config)) {
    return "표시된 내용과 같은 항목은 비워 두시면 됩니다. * 표시 항목은 정보를 입력해 주세요.";
  }
  if (customHeldInfoLabel(config)) return "표시된 내용과 같은 항목은 정정 사항을 비워 두시면 됩니다.";
  return "보유정보와 동일한 항목은 정정 사항을 비워두시면 됩니다.";
}

export function formatTargetFieldValue(value: string | number | null, key: string): string {
  if (value === null || isHeldValueEmpty(value)) return "보유정보 없음";
  if (key === "amount" && typeof value === "number" && Number.isFinite(value)) {
    return `${value.toLocaleString("ko-KR")}원`;
  }
  return String(value);
}

export function hasCompanyVerification(config: SurveyConfig): boolean {
  return Boolean(config.personalization?.enabled && getPersonalizationBlocks(config).some((block) => block.source === "company"));
}

export function hasContractVerification(config: SurveyConfig): boolean {
  return Boolean(config.personalization?.enabled && getPersonalizationBlocks(config).some((block) => block.source === "contract"));
}

/**
 * 1-1·1-3 전용 응답은 일반 문항 검증과 분리해 허용된 키·값만 저장한다.
 * target을 넘기면 필수로 지정한 항목이 비어 있는지도 확인한다(응답 화면·서버 공용).
 */
export function validatePersonalizedAnswers(
  config: SurveyConfig,
  rawAnswers: Record<string, unknown>,
  onlySources?: PersonalizationSource[],
  target?: SurveyTarget | SurveyTargetSnapshot
): ValidationResult {
  const clean: Record<string, unknown> = {};
  const blocks = getPersonalizationBlocks(config);
  const sources = new Set(
    blocks
      .map((block) => block.source)
      .filter((source) => !onlySources || onlySources.includes(source))
  );

  if (sources.has("company")) {
    const raw = rawAnswers[COMPANY_CORRECTIONS_ID];
    if (raw !== undefined && (typeof raw !== "object" || raw === null || Array.isArray(raw))) {
      return { ok: false, message: "기업정보 정정사항의 형식이 올바르지 않습니다.", source: "company" };
    }

    const corrections: Record<string, string> = {};
    const source = (raw || {}) as Record<string, unknown>;
    const companyBlock = blocks.find((block) => block.source === "company");
    for (const field of companyBlock ? visibleBlockFields(companyBlock) : COMPANY_FIELDS) {
      const value = source[field.key];
      if (value === undefined || value === null || String(value).trim() === "") continue;
      corrections[field.key] = String(value).trim().slice(0, 500);
    }
    if (target && companyBlock) {
      const missing = visibleBlockFields(companyBlock)
        .find((field) => isFieldInputRequired(target, "company", field) && !corrections[field.key]);
      if (missing) {
        return { ok: false, message: `"${missing.label}" 정보를 입력해 주세요.`, source: "company", fieldKey: missing.key };
      }
    }
    clean[COMPANY_CORRECTIONS_ID] = corrections;
  }

  if (sources.has("contract")) {
    const requiredBlock = blocks.find((block) => block.source === "contract");
    const requiredFields = target && requiredBlock
      ? visibleBlockFields(requiredBlock).filter((field) => isFieldInputRequired(target, "contract", field))
      : [];
    if (requiredFields.length > 0) {
      const rawInputs = rawAnswers[CONTRACT_INPUTS_ID];
      const inputSource = rawInputs && typeof rawInputs === "object" && !Array.isArray(rawInputs)
        ? rawInputs as Record<string, unknown>
        : {};
      const inputs: Record<string, string> = {};
      for (const field of requiredFields) {
        const value = String(inputSource[field.key] ?? "").trim().slice(0, 500);
        if (!value) {
          return { ok: false, message: `"${field.label}" 정보를 입력해 주세요.`, source: "contract", fieldKey: field.key };
        }
        inputs[field.key] = value;
      }
      clean[CONTRACT_INPUTS_ID] = inputs;
    }

    const rawMatch = rawAnswers[CONTRACT_MATCH_ID];
    if (!Array.isArray(rawMatch) || !rawMatch.every((value) => typeof value === "string")) {
      return { ok: false, message: "기술실시계약 정보의 일치 여부를 선택해 주세요.", source: "contract" };
    }

    const contractBlock = blocks.find((block) => block.source === "contract");
    const allowedOptions = contractMatchOptions(contractBlock);
    const selected = Array.from(new Set(rawMatch)).filter((value) => allowedOptions.includes(value));
    if (selected.length !== rawMatch.length || selected.length === 0) {
      return { ok: false, message: "기술실시계약 정보의 일치 여부를 선택해 주세요.", source: "contract" };
    }

    const hasExclusive = selected.includes("모두 일치") || selected.includes("확인이 어려움");
    if (hasExclusive && selected.length > 1) {
      return { ok: false, message: "‘모두 일치’와 ‘확인이 어려움’은 다른 항목과 함께 선택할 수 없습니다.", source: "contract" };
    }

    const correction = String(rawAnswers[CONTRACT_CORRECTION_ID] ?? "").trim().slice(0, 3000);
    const needsCorrection = selected.some((value) => value !== "모두 일치" && value !== "확인이 어려움");
    if (needsCorrection && !correction) {
      return { ok: false, message: "기술실시계약 정보에서 다른 항목을 선택한 경우 정정 내용을 입력해 주세요.", source: "contract" };
    }

    clean[CONTRACT_MATCH_ID] = selected;
    clean[CONTRACT_CORRECTION_ID] = correction;
  }

  return { ok: true, answers: clean };
}
