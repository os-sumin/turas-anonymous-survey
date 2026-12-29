import crypto from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getDb, isFirebaseConfigured } from "./firebase-admin";
import { hashToken } from "./survey-utils";
import type {
  SurveyTarget,
  SurveyTargetCompany,
  SurveyTargetContract,
  SurveyTargetSnapshot
} from "./types";

export const TARGET_COLLECTION = "survey_targets";

export type SurveyTargetInput = {
  companyId: string;
  projectId: string;
  contractId?: string;
  company: SurveyTargetCompany;
  contract: SurveyTargetContract;
  sourceData?: Record<string, string | number | null>;
  expiresAt?: string;
};

export type IssuedSurveyTarget = SurveyTarget & {
  link: string;
  directLink: string;
};

export type SurveyCompanyAccess = {
  companyId: string;
  companyName: string;
  contractCount: number;
};

export type ResolvedSurveyTarget = {
  target: SurveyTarget;
  tokenHash: string;
  credentialField: "token_hash" | "code_token_hash";
};

export type TargetResolution =
  | { ok: true; value: ResolvedSurveyTarget }
  | { ok: false; status: 400 | 403 | 404 | 410 | 503; message: string };

export type ContractCodeResolution =
  | { ok: true; value: ResolvedSurveyTarget; accessToken: string }
  | { ok: false; status: 400 | 403 | 404 | 410 | 503; message: string };

export type CompanyAccessResolution =
  | { ok: true; value: SurveyCompanyAccess }
  | { ok: false; status: 400 | 403 | 404 | 410 | 503; message: string };

/** 공용 링크·기업 링크에서 계약ID를 입력해 조사대상을 조회할 수 있는 설문인지 */
export function isContractCodeEnabled(config: { personalization?: { contractCodeDisabled?: boolean } }): boolean {
  return config.personalization?.contractCodeDisabled !== true;
}

export function isPersonalizedSurvey(config: { personalization?: { enabled?: boolean } }): boolean {
  return Boolean(config.personalization?.enabled);
}

export function makeSurveyTargetId(surveyId: string, input: SurveyTargetInput): string {
  const businessKey = [surveyId, input.companyId, input.projectId, input.contractId || "-"]
    .map((value) => String(value).trim())
    .join("|");
  return crypto.createHash("sha256").update(businessKey).digest("hex").slice(0, 32);
}

export function createAccessToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/** 메일로 안내하는 계약ID의 대소문자·공백 차이를 없앤다. */
export function normalizeContractAccessCode(value: string): string {
  return String(value || "").trim().replace(/\s+/g, "").toUpperCase();
}

function accessCodeHash(surveyId: string, contractId: string): string | null {
  const normalized = normalizeContractAccessCode(contractId);
  return normalized ? hashToken(`contract-access:${surveyId}:${normalized}`) : null;
}

function createContractCodeToken(surveyId: string, targetId: string, contractId: string): string | null {
  const secret = process.env.TOKEN_HASH_SECRET;
  const normalized = normalizeContractAccessCode(contractId);
  if (!secret || !normalized) return null;
  return crypto
    .createHmac("sha256", secret)
    .update(`contract-code-token:${surveyId}:${targetId}:${normalized}`)
    .digest("base64url");
}

function createCompanyAccessToken(surveyId: string, companyId: string): string | null {
  const secret = process.env.TOKEN_HASH_SECRET;
  if (!secret || !companyId) return null;
  return crypto.createHmac("sha256", secret).update(`company-access:${surveyId}:${companyId}`).digest("base64url");
}

export function toTargetSnapshot(target: SurveyTarget): SurveyTargetSnapshot {
  return {
    targetId: target.targetId,
    surveyId: target.surveyId,
    companyId: target.companyId,
    projectId: target.projectId,
    contractId: target.contractId,
    company: { ...target.company },
    contract: { ...target.contract },
    sourceData: target.sourceData ? { ...target.sourceData } : undefined
  };
}

export async function resolveSurveyTarget(surveyId: string, token?: string): Promise<TargetResolution> {
  if (!token) return { ok: false, status: 400, message: "조사대상 링크 정보가 없습니다." };
  if (!isFirebaseConfigured()) {
    return { ok: false, status: 503, message: "조사대상 저장소가 설정되지 않았습니다." };
  }

  if (!hasSecureTokenSecret()) {
    return { ok: false, status: 503, message: "조사대상 링크 보안 설정이 완료되지 않았습니다." };
  }
  const tokenHash = hashToken(token);
  if (!tokenHash) {
    return { ok: false, status: 503, message: "조사대상 링크 보안 설정이 완료되지 않았습니다." };
  }

  let credentialField: ResolvedSurveyTarget["credentialField"] = "token_hash";
  let snap = await getDb()
    .collection(TARGET_COLLECTION)
    .where("token_hash", "==", tokenHash)
    .limit(1)
    .get();

  if (snap.empty) {
    credentialField = "code_token_hash";
    snap = await getDb()
      .collection(TARGET_COLLECTION)
      .where("code_token_hash", "==", tokenHash)
      .limit(1)
      .get();
  }

  if (snap.empty) return { ok: false, status: 404, message: "유효하지 않은 조사 링크입니다." };

  const doc = snap.docs[0];
  const data = doc.data() as Record<string, unknown>;
  if (data.survey_id !== surveyId) {
    return { ok: false, status: 403, message: "이 설문에 사용할 수 없는 조사 링크입니다." };
  }
  if (data.active === false) {
    return { ok: false, status: 410, message: "사용이 중지된 조사 링크입니다." };
  }

  const expiresAt = typeof data.expires_at === "string" ? data.expires_at : undefined;
  if (expiresAt) {
    const expires = new Date(expiresAt);
    if (!Number.isNaN(expires.getTime()) && Date.now() > expires.getTime()) {
      return { ok: false, status: 410, message: "사용기간이 만료된 조사 링크입니다." };
    }
  }

  const target: SurveyTarget = {
    targetId: doc.id,
    surveyId,
    companyId: String(data.company_id || ""),
    projectId: String(data.project_id || ""),
    contractId: String(data.contract_id || ""),
    company: normalizeCompany(data.company),
    contract: normalizeContract(data.contract),
    sourceData: normalizeSourceData(data.source_data),
    active: data.active !== false,
    expiresAt,
    responseId: typeof data.response_id === "string" ? data.response_id : undefined
  };

  return { ok: true, value: { target, tokenHash, credentialField } };
}

/** 계약ID 확인 후 URL에는 계약ID 대신 추측할 수 없는 접근 토큰을 돌려준다. */
export async function resolveContractAccessCode(
  surveyId: string,
  contractId: string,
  companyToken?: string
): Promise<ContractCodeResolution> {
  if (!isFirebaseConfigured()) {
    return { ok: false, status: 503, message: "조사대상 저장소가 설정되지 않았습니다." };
  }
  if (!hasSecureTokenSecret()) {
    return { ok: false, status: 503, message: "조사대상 링크 보안 설정이 완료되지 않았습니다." };
  }

  const codeHash = accessCodeHash(surveyId, contractId);
  if (!codeHash) return { ok: false, status: 400, message: "계약ID를 입력해 주세요." };

  const snap = await getDb()
    .collection(TARGET_COLLECTION)
    .where("access_code_hash", "==", codeHash)
    .limit(2)
    .get();

  if (snap.empty) {
    return { ok: false, status: 404, message: "계약ID를 확인할 수 없습니다. 안내 메일의 코드를 다시 확인해 주세요." };
  }
  if (snap.size !== 1) {
    return { ok: false, status: 403, message: "동일한 계약ID가 중복 등록되어 있습니다. 조사 담당자에게 문의해 주세요." };
  }

  const doc = snap.docs[0];
  const data = doc.data() as Record<string, unknown>;
  if (data.survey_id !== surveyId || data.active === false) {
    return { ok: false, status: 410, message: "현재 사용할 수 없는 계약ID입니다." };
  }
  if (companyToken) {
    const companyTokenHash = hashToken(companyToken);
    if (!companyTokenHash || data.company_token_hash !== companyTokenHash) {
      return { ok: false, status: 403, message: "이 기업의 계약ID가 아닙니다. 안내받은 기업 링크와 계약ID를 확인해 주세요." };
    }
  }

  const expiresAt = typeof data.expires_at === "string" ? data.expires_at : undefined;
  if (expiresAt) {
    const expires = new Date(expiresAt);
    if (!Number.isNaN(expires.getTime()) && Date.now() > expires.getTime()) {
      return { ok: false, status: 410, message: "사용기간이 만료된 계약ID입니다." };
    }
  }

  const accessToken = createContractCodeToken(surveyId, doc.id, contractId);
  const tokenHash = accessToken ? hashToken(accessToken) : null;
  if (!accessToken || !tokenHash || data.code_token_hash !== tokenHash) {
    return {
      ok: false,
      status: 403,
      message: "계약ID 접속정보가 아직 등록되지 않았습니다. 관리자가 조사대상 엑셀을 다시 등록해야 합니다."
    };
  }

  const target: SurveyTarget = {
    targetId: doc.id,
    surveyId,
    companyId: String(data.company_id || ""),
    projectId: String(data.project_id || ""),
    contractId: String(data.contract_id || ""),
    company: normalizeCompany(data.company),
    contract: normalizeContract(data.contract),
    sourceData: normalizeSourceData(data.source_data),
    active: data.active !== false,
    expiresAt,
    responseId: typeof data.response_id === "string" ? data.response_id : undefined
  };

  return {
    ok: true,
    value: { target, tokenHash, credentialField: "code_token_hash" },
    accessToken
  };
}

/** 기업별 링크를 확인하고 링크에 연결된 기업명과 계약 건수를 반환한다. */
export async function resolveSurveyCompany(surveyId: string, companyToken?: string): Promise<CompanyAccessResolution> {
  if (!companyToken) return { ok: false, status: 400, message: "기업 맞춤형 링크 정보가 없습니다." };
  if (!isFirebaseConfigured()) return { ok: false, status: 503, message: "조사대상 저장소가 설정되지 않았습니다." };
  if (!hasSecureTokenSecret()) return { ok: false, status: 503, message: "조사대상 링크 보안 설정이 완료되지 않았습니다." };
  const companyTokenHash = hashToken(companyToken);
  if (!companyTokenHash) return { ok: false, status: 503, message: "기업 맞춤형 링크 보안 설정이 완료되지 않았습니다." };
  const snap = await getDb().collection(TARGET_COLLECTION).where("company_token_hash", "==", companyTokenHash).get();
  if (snap.empty) return { ok: false, status: 404, message: "유효하지 않은 기업 맞춤형 링크입니다." };
  const valid = snap.docs.filter((doc) => {
    const data = doc.data() as Record<string, unknown>;
    if (data.survey_id !== surveyId || data.active === false) return false;
    const expiresAt = typeof data.expires_at === "string" ? new Date(data.expires_at) : null;
    return !expiresAt || Number.isNaN(expiresAt.getTime()) || Date.now() <= expiresAt.getTime();
  });
  if (!valid.length) return { ok: false, status: 410, message: "사용기간이 만료되었거나 중지된 기업 링크입니다." };
  const first = valid[0].data() as Record<string, unknown>;
  const company = normalizeCompany(first.company);
  return { ok: true, value: { companyId: String(first.company_id || ""), companyName: company.name, contractCount: valid.length } };
}

/** 설문 제작 화면 미리보기용 조사대상 1건. 토큰과 토큰 해시는 반환하지 않는다. */
export async function getSurveyTargetPreview(surveyId: string): Promise<SurveyTarget | null> {
  if (!isFirebaseConfigured()) throw new Error("Firebase가 설정되지 않았습니다.");
  const snap = await getDb()
    .collection(TARGET_COLLECTION)
    .where("survey_id", "==", surveyId)
    .limit(1)
    .get();
  if (snap.empty) return null;

  const doc = snap.docs[0];
  const data = doc.data() as Record<string, unknown>;
  return {
    targetId: doc.id,
    surveyId,
    companyId: String(data.company_id || ""),
    projectId: String(data.project_id || ""),
    contractId: String(data.contract_id || ""),
    company: normalizeCompany(data.company),
    contract: normalizeContract(data.contract),
    sourceData: normalizeSourceData(data.source_data),
    active: data.active !== false,
    expiresAt: typeof data.expires_at === "string" ? data.expires_at : undefined,
    responseId: typeof data.response_id === "string" ? data.response_id : undefined
  };
}

/**
 * 조사대상을 등록하면서 새 링크를 발급한다. 같은 기업+과제+계약을 다시 올리면
 * targetId는 유지되고 접근 토큰만 교체되어 이전 링크는 자동으로 무효화된다.
 */
export async function issueSurveyTargets(
  surveyId: string,
  inputs: SurveyTargetInput[],
  baseUrl: string,
  options: { contractCode?: boolean } = {}
): Promise<IssuedSurveyTarget[]> {
  // 계약ID 입력 화면을 끈 설문은 계약ID로 조회할 수 있는 정보를 아예 저장하지 않는다
  const useContractCode = options.contractCode !== false;
  if (!isFirebaseConfigured()) throw new Error("Firebase가 설정되지 않았습니다.");
  if (!hasSecureTokenSecret()) throw new Error("TOKEN_HASH_SECRET을 32자 이상의 무작위 값으로 설정해 주세요.");

  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const seen = new Set<string>();
  const seenContractIds = new Set<string>();
  const companyCredentials = new Map<string, { token: string; tokenHash: string }>();
  const issued = inputs.map((raw) => {
    const input = normalizeInput(raw);
    const targetId = makeSurveyTargetId(surveyId, input);
    if (seen.has(targetId)) {
      throw new Error(`중복 조사대상이 있습니다: ${input.companyId} / ${input.projectId} / ${input.contractId || "계약ID 없음"}`);
    }
    seen.add(targetId);

    const token = createAccessToken();
    const tokenHash = hashToken(token);
    if (!tokenHash) throw new Error("조사대상 토큰을 생성하지 못했습니다.");

    let companyCredential = companyCredentials.get(input.companyId);
    if (!companyCredential) {
      const companyToken = createCompanyAccessToken(surveyId, input.companyId);
      if (!companyToken) throw new Error("기업 맞춤형 토큰을 생성하지 못했습니다.");
      const companyTokenHash = hashToken(companyToken);
      if (!companyTokenHash) throw new Error("기업 맞춤형 토큰을 생성하지 못했습니다.");
      companyCredential = { token: companyToken, tokenHash: companyTokenHash };
      companyCredentials.set(input.companyId, companyCredential);
    }

    const codeHash = useContractCode && input.contractId ? accessCodeHash(surveyId, input.contractId) : null;
    const codeToken = useContractCode && input.contractId ? createContractCodeToken(surveyId, targetId, input.contractId) : null;
    const codeTokenHash = codeToken ? hashToken(codeToken) : null;
    const contractKey = normalizeContractAccessCode(input.contractId || "");
    if (contractKey) {
      if (seenContractIds.has(contractKey)) {
        throw new Error(`계약ID로 쓰는 값이 중복되어 있습니다: ${input.contractId}`);
      }
      seenContractIds.add(contractKey);
    }

    const target: SurveyTarget = {
      targetId,
      surveyId,
      companyId: input.companyId,
      projectId: input.projectId,
      contractId: input.contractId || "",
      company: input.company,
      contract: input.contract,
      sourceData: input.sourceData,
      active: true,
      expiresAt: input.expiresAt
    };

    return {
      target,
      tokenHash,
      companyTokenHash: companyCredential.tokenHash,
      codeHash,
      codeTokenHash,
      link: `${normalizedBase}/survey/${encodeURIComponent(surveyId)}?c=${encodeURIComponent(companyCredential.token)}`,
      directLink: `${normalizedBase}/survey/${encodeURIComponent(surveyId)}?t=${encodeURIComponent(token)}`
    };
  });

  const db = getDb();
  for (let offset = 0; offset < issued.length; offset += 400) {
    const batch = db.batch();
    for (const item of issued.slice(offset, offset + 400)) {
      const ref = db.collection(TARGET_COLLECTION).doc(item.target.targetId);
      batch.set(
        ref,
        {
          survey_id: surveyId,
          company_id: item.target.companyId,
          project_id: item.target.projectId,
          contract_id: item.target.contractId,
          company: item.target.company,
          contract: item.target.contract,
          source_data: item.target.sourceData || null,
          active: true,
          expires_at: item.target.expiresAt || null,
          token_hash: item.tokenHash,
          company_token_hash: item.companyTokenHash,
          access_code_hash: item.codeHash,
          code_token_hash: item.codeTokenHash,
          updated_at: FieldValue.serverTimestamp()
        },
        { merge: true }
      );
    }
    await batch.commit();
  }

  return issued.map(({ target, link, directLink }) => ({ ...target, link, directLink }));
}

function normalizeInput(input: SurveyTargetInput): SurveyTargetInput {
  const companyId = String(input.companyId || "").trim();
  const projectId = String(input.projectId || "").trim();
  if (!companyId) throw new Error("기업ID가 비어 있는 조사대상이 있습니다.");
  if (!projectId) throw new Error(`과제ID가 비어 있습니다: ${companyId}`);

  const amount = input.contract?.amount;
  const expiresAt = input.expiresAt ? String(input.expiresAt).trim() : undefined;
  if (expiresAt && Number.isNaN(new Date(expiresAt).getTime())) {
    throw new Error(`링크만료일시 형식이 올바르지 않습니다: ${companyId} / ${projectId}`);
  }
  return {
    companyId,
    projectId,
    contractId: String(input.contractId || "").trim(),
    company: normalizeCompany(input.company),
    contract: {
      ...normalizeContract(input.contract),
      amount: amount === null || amount === undefined ? null : Number(amount)
    },
    sourceData: normalizeSourceData(input.sourceData),
    expiresAt
  };
}

function normalizeSourceData(value: unknown): Record<string, string | number | null> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result: Record<string, string | number | null> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (raw === null || typeof raw === "string" || typeof raw === "number") result[key] = raw;
    else result[key] = String(raw ?? "");
  }
  return result;
}

function hasSecureTokenSecret(): boolean {
  return Boolean(process.env.TOKEN_HASH_SECRET && process.env.TOKEN_HASH_SECRET.length >= 32);
}

function normalizeCompany(value: unknown): SurveyTargetCompany {
  const source = (value || {}) as Record<string, unknown>;
  return {
    name: String(source.name || "").trim(),
    businessNumber: String(source.businessNumber || "").trim(),
    representative: String(source.representative || "").trim(),
    region: String(source.region || "").trim(),
    size: String(source.size || "").trim(),
    industry: String(source.industry || "").trim()
  };
}

function normalizeContract(value: unknown): SurveyTargetContract {
  const source = (value || {}) as Record<string, unknown>;
  const rawAmount = source.amount;
  const amount = rawAmount === null || rawAmount === undefined || rawAmount === "" ? null : Number(rawAmount);
  return {
    projectName: String(source.projectName || "").trim(),
    transferInstitution: String(source.transferInstitution || "").trim(),
    contractName: String(source.contractName || "").trim(),
    signedAt: String(source.signedAt || "").trim(),
    periodStart: String(source.periodStart || "").trim(),
    periodEnd: String(source.periodEnd || "").trim(),
    amount: Number.isFinite(amount) ? amount : null
  };
}
