"use client";

import { useEffect, useState } from "react";
import type {
  GridColumn,
  QuestionType,
  ShowIfCondition,
  ShowIfRule,
  SurveyConfig,
  SurveyDownloadFile,
  SurveyImage,
  SurveyQuestion,
  SurveySection
} from "@/lib/types";
import { makeDefaultPersonalizationBlocks } from "@/lib/personalization";
import { getConditionOperator, getConditionRules, otherLabelOf } from "@/lib/survey-utils";
import PersonalizationBlockEditor from "@/components/PersonalizationBlockEditor";

type DraftQuestion = SurveyQuestion;
type DraftSection = SurveySection;
type SurveyListItem = {
  id: string;
  title: string;
  agency: string;
  source: "firestore" | "code";
  responseCount: number;
  archived: boolean;
};

const PASSWORD_STORAGE_KEY = "turas_admin_password";

const questionTypes: { value: QuestionType; label: string }[] = [
  { value: "info", label: "안내·자료 블록(응답 없음)" },
  { value: "single", label: "단일선택" },
  { value: "multiple", label: "복수선택" },
  { value: "ranking", label: "순위선택" },
  { value: "matrix", label: "행렬형(표)" },
  { value: "grid", label: "입력형 표(칸 입력)" },
  { value: "text", label: "단답형" },
  { value: "textarea", label: "장문형" },
  { value: "number", label: "숫자형" },
  { value: "scale", label: "척도형" },
  { value: "file", label: "파일첨부" }
];

function makeInitialSurvey(): SurveyConfig {
  return {
    id: "new_survey_2027",
    agency: "한국산업기술진흥원 (KIAT)",
    title: "새 설문 제목을 입력해 주세요.",
    subtitle: "",
    description: "설문 목적을 입력해 주세요.",
    notice: ["제출해 주신 자료는 조사 목적 외에는 사용되지 않습니다."],
    endAt: "",
    anonymous: false,
    personalization: {
      enabled: false,
      companyVerification: true,
      contractVerification: true
    },
    sections: [
      {
        id: "section_1",
        title: "1. 기본 문항",
        description: "설문 목적에 맞게 문항을 수정해 주세요.",
        questions: [
          {
            id: "q1",
            type: "text",
            title: "귀사의 기업명을 입력해 주세요.",
            required: true
          }
        ]
      }
    ]
  };
}

const initialSurvey: SurveyConfig = makeInitialSurvey();

export default function SurveyBuilder() {
  const [password, setPassword] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [survey, setSurvey] = useState<SurveyConfig>(initialSurvey);
  const [selectedSectionId, setSelectedSectionId] = useState(initialSurvey.sections[0].id);
  const [toast, setToast] = useState("");
  const [saving, setSaving] = useState(false);
  const [surveyList, setSurveyList] = useState<SurveyListItem[]>([]);
  const [showList, setShowList] = useState(false);
  const [openGroups, setOpenGroups] = useState({ active: true, pending: false, archived: false });
  const [origin, setOrigin] = useState("");
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);

  function askConfirm(opts: { title: string; message: string; confirmLabel: string; onConfirm: () => void }) {
    setConfirmState(opts);
  }

  const selectedSection =
    survey.sections.find((section) => section.id === selectedSectionId) || survey.sections[0];
  const priorSectionChoices = priorChoiceQuestionsForSection(survey, selectedSection.id);

  const shareUrl = origin ? `${origin}/survey/${survey.id}` : `/survey/${survey.id}`;

  useEffect(() => {
    const stored = sessionStorage.getItem(PASSWORD_STORAGE_KEY);
    if (stored) setPassword(stored);
    setOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    if (password) void refreshList(password);
    // refreshList는 전달받은 비밀번호와 상태 setter만 사용한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [password]);

  function showToast(message: string) {
    setToast(message);
    setTimeout(() => setToast(""), 2500);
  }

  async function refreshList(pw: string) {
    try {
      const response = await fetch("/api/admin/surveys", { headers: { "x-admin-password": pw } });
      if (response.status === 401) {
        sessionStorage.removeItem(PASSWORD_STORAGE_KEY);
        setPassword("");
        showToast("비밀번호가 올바르지 않습니다.");
        return;
      }
      const result = (await response.json()) as { ok?: boolean; surveys?: SurveyListItem[] };
      if (result.ok && result.surveys) setSurveyList(result.surveys);
    } catch {
      showToast("설문 목록을 불러오지 못했습니다.");
    }
  }

  function submitPassword() {
    const value = passwordInput.trim();
    if (!value) return;
    sessionStorage.setItem(PASSWORD_STORAGE_KEY, value);
    setPassword(value);
    setPasswordInput("");
  }

  function saveSurvey() {
    // 이미 배포되어 응답을 받고 있는 설문을 덮어쓰는 경우 확인 단계를 둔다
    const existing = surveyList.find((s) => s.id === survey.id && s.source === "firestore");
    if (existing && existing.responseCount > 0) {
      askConfirm({
        title: "배포된 설문 덮어쓰기",
        message:
          `"${survey.title}" 설문은 이미 배포되어 ${existing.responseCount}건의 응답을 받았습니다.\n\n` +
          "문항을 바꾸면 이미 받은 응답과 구조가 어긋날 수 있습니다(기존 응답은 그대로 보존됩니다). " +
          "그래도 저장하시겠습니까?",
        confirmLabel: "저장하기",
        onConfirm: () => void doSave()
      });
      return;
    }
    void doSave();
  }

  async function doSave() {
    setSaving(true);
    try {
      const serialized = JSON.stringify({ config: survey });
      // Firestore 문서 한도(약 1MB) 초과 방지 — 주로 업로드한 이미지(base64) 때문
      const sizeKB = Math.round(new Blob([serialized]).size / 1024);
      if (sizeKB > 950) {
        showToast(`설문 용량이 너무 큽니다 (${sizeKB}KB). 이미지를 URL 링크로 바꾸거나 개수를 줄여 주세요.`);
        setSaving(false);
        return;
      }
      const response = await fetch("/api/admin/surveys", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-password": password },
        body: serialized
      });
      const result = (await response.json()) as { ok?: boolean; message?: string };

      if (!response.ok || !result.ok) {
        throw new Error(result.message || "저장에 실패했습니다.");
      }

      showToast(`저장되었습니다. (${survey.id})`);
      void refreshList(password);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "저장에 실패했습니다.");
    } finally {
      setSaving(false);
    }
  }

  function loadSurvey(item: SurveyListItem) {
    if (!item?.id) return;
    // 이미 배포되어 응답을 받은 설문을 수정하려는 경우 확인 단계를 둔다
    if (item.responseCount > 0) {
      askConfirm({
        title: "배포된 설문 수정",
        message:
          `"${item.title}" 설문은 이미 배포되어 ${item.responseCount}건의 응답을 받고 있습니다.\n\n` +
          "불러와서 수정한 뒤 저장하면 응답자에게 보이는 설문이 바뀝니다. " +
          "이미 받은 응답과 문항 구조가 어긋날 수 있으니 주의하세요. 불러와서 수정하시겠습니까?",
        confirmLabel: "불러와서 수정",
        onConfirm: () => void doLoad(item.id)
      });
      return;
    }
    void doLoad(item.id);
  }

  async function doLoad(surveyId: string) {
    if (!surveyId) return;
    try {
      const response = await fetch(`/api/admin/surveys?id=${encodeURIComponent(surveyId)}`, {
        headers: { "x-admin-password": password }
      });
      const result = (await response.json()) as { ok?: boolean; config?: SurveyConfig; message?: string };

      if (!response.ok || !result.ok || !result.config) {
        throw new Error(result.message || "불러오기에 실패했습니다.");
      }

      const repaired = repairDuplicateQuestionIds(result.config);
      setSurvey(repaired.config);
      setSelectedSectionId(repaired.config.sections[0]?.id || "");
      setShowList(false);
      showToast(
        repaired.changed
          ? `${surveyId} 를 불러오면서 중복 문항 ID를 자동 정리했습니다. 저장을 눌러 반영해 주세요.`
          : `${surveyId} 를 불러왔습니다.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "불러오기에 실패했습니다.");
    }
  }

  function toggleArchive(item: SurveyListItem) {
    if (item.source === "code") {
      showToast("코드에 정의된 설문은 보관 상태를 바꿀 수 없습니다.");
      return;
    }
    const toArchive = !item.archived;
    askConfirm({
      title: toArchive ? "설문 보관(종료)" : "설문 다시 열기",
      message: toArchive
        ? `"${item.title}" 설문을 보관하면 응답 페이지가 닫혀 더 이상 응답을 받지 않습니다.\n` +
          "이미 받은 응답은 그대로 보존됩니다. 보관할까요?"
        : `"${item.title}" 설문을 다시 열면 응답 페이지가 열려 다시 응답을 받습니다. 진행할까요?`,
      confirmLabel: toArchive ? "보관하기" : "다시 열기",
      onConfirm: () => void applyArchive(item.id, toArchive)
    });
  }

  async function applyArchive(surveyId: string, archived: boolean) {
    try {
      const res = await fetch(`/api/admin/surveys?id=${encodeURIComponent(surveyId)}`, {
        headers: { "x-admin-password": password }
      });
      const loaded = (await res.json()) as { ok?: boolean; config?: SurveyConfig; message?: string };
      if (!res.ok || !loaded.ok || !loaded.config) throw new Error(loaded.message || "설문을 불러오지 못했습니다.");

      const next = { ...loaded.config, archived };
      const saveRes = await fetch("/api/admin/surveys", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-password": password },
        body: JSON.stringify({ config: next })
      });
      const saved = (await saveRes.json()) as { ok?: boolean; message?: string };
      if (!saveRes.ok || !saved.ok) throw new Error(saved.message || "상태 변경에 실패했습니다.");

      // 지금 편집 중인 설문과 같으면 화면 상태도 맞춰줌
      if (survey.id === surveyId) setSurvey((prev) => ({ ...prev, archived }));

      showToast(archived ? "보관함으로 옮겼습니다 (응답 종료)." : "다시 열었습니다 (응답 재개).");
      void refreshList(password);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "상태 변경에 실패했습니다.");
    }
  }

  async function deleteSurvey(item: SurveyListItem) {
    if (item.source === "code") {
      showToast("코드에 정의된 설문은 여기서 삭제할 수 없습니다.");
      return;
    }

    const warning =
      item.responseCount > 0
        ? `\n\n이미 ${item.responseCount}건의 응답이 수집되어 있습니다.\n응답과 첨부파일은 삭제되지 않고 남지만, 설문 페이지는 더 이상 열리지 않습니다.`
        : "";

    if (!confirm(`"${item.title}" (${item.id}) 설문을 삭제할까요?${warning}`)) return;

    try {
      const response = await fetch(`/api/admin/surveys?id=${encodeURIComponent(item.id)}`, {
        method: "DELETE",
        headers: { "x-admin-password": password }
      });
      const result = (await response.json()) as { ok?: boolean; message?: string; warning?: string };

      if (!response.ok || !result.ok) {
        throw new Error(result.message || "삭제에 실패했습니다.");
      }

      showToast(result.warning || `${item.id} 를 삭제했습니다.`);
      void refreshList(password);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "삭제에 실패했습니다.");
    }
  }

  function updateSurvey<K extends keyof SurveyConfig>(key: K, value: SurveyConfig[K]) {
    setSurvey((prev) => ({ ...prev, [key]: value }));
  }

  function addSection() {
    const section: DraftSection = {
      id: `section_${survey.sections.length + 1}`,
      title: `${survey.sections.length + 1}. 새 섹션`,
      description: "",
      questions: []
    };
    setSurvey((prev) => ({ ...prev, sections: [...prev.sections, section] }));
    setSelectedSectionId(section.id);
  }

  function updateSection(sectionId: string, patch: Partial<DraftSection>) {
    setSurvey((prev) => ({
      ...prev,
      sections: prev.sections.map((section) =>
        section.id === sectionId ? { ...section, ...patch } : section
      )
    }));
    if (patch.id) setSelectedSectionId(patch.id);
  }

  function removeSection(sectionId: string) {
    if (survey.sections.length <= 1) {
      alert("섹션은 최소 1개가 필요합니다.");
      return;
    }
    const nextSections = survey.sections.filter((section) => section.id !== sectionId);
    setSurvey((prev) => ({ ...prev, sections: nextSections }));
    setSelectedSectionId(nextSections[0].id);
  }

  function addQuestion(sectionId: string, type: QuestionType = "single") {
    setSurvey((prev) => ({
      ...prev,
      sections: prev.sections.map((section) =>
        section.id === sectionId
          ? {
              ...section,
              questions: [
                ...section.questions,
                normalizeQuestion({
                  id: nextAvailableQuestionId(prev),
                  type,
                  title: "새 문항을 입력해 주세요.",
                  required: false
                })
              ]
            }
          : section
      )
    }));
  }

  function updateQuestion(sectionId: string, questionIndex: number, patch: Partial<DraftQuestion>) {
    setSurvey((prev) => {
      const sectionIndex = prev.sections.findIndex((section) => section.id === sectionId);
      const section = prev.sections[sectionIndex];
      const question = section?.questions[questionIndex];
      if (!section || !question) return prev;

      if (patch.id !== undefined && patch.id !== question.id) {
        const nextId = patch.id.trim();
        if (!nextId) {
          setTimeout(() => showToast("문항 ID는 비워둘 수 없습니다."), 0);
          return prev;
        }
        const duplicate = prev.sections.some((item, itemIndex) =>
          item.questions.some((candidate, candidateIndex) =>
            candidate.id === nextId && (itemIndex !== sectionIndex || candidateIndex !== questionIndex)
          )
        );
        if (duplicate) {
          setTimeout(() => showToast(`문항 ID ‘${nextId}’는 이미 사용 중입니다.`), 0);
          return prev;
        }
        return renameQuestionId(prev, sectionIndex, questionIndex, nextId);
      }

      const sections = [...prev.sections];
      const questions = [...section.questions];
      questions[questionIndex] = normalizeQuestion({ ...question, ...patch });
      sections[sectionIndex] = { ...section, questions };
      return { ...prev, sections };
    });
  }

  function removeQuestion(sectionId: string, questionIndex: number) {
    setSurvey((prev) => ({
      ...prev,
      sections: prev.sections.map((section) => {
        if (section.id !== sectionId) return section;
        return {
          ...section,
          questions: section.questions.filter((_, index) => index !== questionIndex)
        };
      })
    }));
  }

  function moveQuestion(sectionId: string, questionIndex: number, direction: -1 | 1) {
    setSurvey((prev) => {
      const sectionIndex = prev.sections.findIndex((item) => item.id === sectionId);
      const section = prev.sections[sectionIndex];
      const destination = questionIndex + direction;
      if (!section || questionIndex < 0 || destination < 0 || destination >= section.questions.length) return prev;

      const reordered = [...section.questions];
      [reordered[questionIndex], reordered[destination]] = [reordered[destination], reordered[questionIndex]];
      const sections = [...prev.sections];
      sections[sectionIndex] = { ...section, questions: reordered };
      const nextSurvey: SurveyConfig = { ...prev, sections };

      const invalid = nextSurvey.sections
        .flatMap((item) => item.questions)
        .find((question) => {
          if (!question.showIf) return false;
          const priorIds = new Set(priorChoiceQuestions(nextSurvey, question.id).map((candidate) => candidate.id));
          return getConditionRules(question.showIf).some((rule) => !priorIds.has(rule.questionId));
        });
      if (invalid) {
        setTimeout(() => showToast(`‘${invalid.title}’의 분기 기준보다 앞으로 옮길 수 없습니다.`), 0);
        return prev;
      }

      return nextSurvey;
    });
  }

  async function copyShareUrl() {
    await navigator.clipboard.writeText(shareUrl);
    showToast("응답 링크가 복사되었습니다.");
  }

  function startNewSurvey() {
    const fresh = makeInitialSurvey();
    setSurvey(fresh);
    setSelectedSectionId(fresh.sections[0].id);
    setShowList(false);
    showToast("새 설문을 시작했습니다. 저장하면 보관함에 담깁니다.");
  }

  function createNewSurvey() {
    // 편집 중인 내용이 있으면(빈 초기 설문이 아니면) 확인 단계를 둔다
    const isPristine = JSON.stringify(survey) === JSON.stringify(makeInitialSurvey());
    if (isPristine) {
      startNewSurvey();
      return;
    }
    askConfirm({
      title: "설문 새로 만들기",
      message:
        "지금 편집 중인 내용이 화면에서 사라집니다.\n" +
        "보관함에 저장하지 않은 변경사항은 복구할 수 없어요. 새 설문을 시작할까요?\n\n" +
        "(이미 보관함에 저장된 설문은 그대로 남아 있습니다.)",
      confirmLabel: "새로 시작",
      onConfirm: startNewSurvey
    });
  }

  if (!password) {
    return (
      <main className="builder-gate">
        <div className="builder-gate-card">
          <h1>TURAS Survey Builder</h1>
          <p>관리자 비밀번호를 입력해 주세요.</p>
          <input
            type="password"
            value={passwordInput}
            autoFocus
            onChange={(event) => setPasswordInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") submitPassword();
            }}
          />
          <button className="builder-btn primary" onClick={submitPassword}>
            들어가기
          </button>
          {toast && <div className="builder-gate-error">{toast}</div>}
        </div>
      </main>
    );
  }

  function renderSurveyRow(item: SurveyListItem) {
    return (
      <div className="survey-list-row" key={item.id}>
        <div className="survey-list-info">
          <div className="survey-list-title">
            {item.title}
            {item.source === "code" && <span className="survey-list-tag">코드</span>}
            {item.archived && <span className="survey-list-tag archived-tag">보관됨</span>}
            {!item.archived && item.source === "firestore" && item.responseCount > 0 && (
              <span className="survey-list-tag deployed">진행 중 · 응답 {item.responseCount}건</span>
            )}
            {!item.archived && item.source === "firestore" && item.responseCount === 0 && (
              <span className="survey-list-tag draft">응답 대기</span>
            )}
          </div>
          <div className="survey-list-meta">
            {item.id} · 응답 {item.responseCount}건
          </div>
        </div>
        <div className="survey-list-actions">
          <button className="builder-btn secondary" onClick={() => loadSurvey(item)}>
            {item.responseCount > 0 ? "불러와서 수정" : "불러오기"}
          </button>
          {item.source === "firestore" && (
            <button className="builder-btn secondary" onClick={() => toggleArchive(item)}>
              {item.archived ? "다시 열기" : "보관(종료)"}
            </button>
          )}
          <button className="builder-btn danger" disabled={item.source === "code"} onClick={() => deleteSurvey(item)}>
            삭제
          </button>
        </div>
      </div>
    );
  }

  return (
    <main className="builder-shell">
      <header className="builder-topbar">
        <div>
          <div className="builder-logo">TURAS Survey Builder</div>
          <div className="builder-sub">설문 문항 생성 및 저장</div>
        </div>
        <div className="builder-actions">
          <button className="builder-btn secondary" onClick={createNewSurvey}>
            + 설문 새로 만들기
          </button>
          <button
            className="builder-btn secondary"
            onClick={() => {
              setShowList((v) => !v);
              if (password) void refreshList(password);
            }}
          >
            📁 보관함 {surveyList.length > 0 ? `(${surveyList.length})` : ""}
          </button>
          <a className="builder-btn secondary" href="/admin/responses">
            응답 현황
          </a>
          <a className="builder-btn secondary" href="/admin/targets">
            조사대상 관리
          </a>
          <a className="builder-btn secondary" href={`/survey/${survey.id}`} target="_blank">
            응답화면 열기
          </a>
          <button className="builder-btn primary builder-save" onClick={saveSurvey} disabled={saving}>
            {saving ? "저장 중..." : "💾 저장하기"}
          </button>
        </div>
      </header>

      {toast && <div className="builder-toast">{toast}</div>}

      {showList && (() => {
        const active = surveyList.filter((s) => !s.archived && s.responseCount > 0);
        const pending = surveyList.filter((s) => !s.archived && s.responseCount === 0);
        const archived = surveyList.filter((s) => s.archived);
        const toggleGroup = (key: "active" | "pending" | "archived") =>
          setOpenGroups((g) => ({ ...g, [key]: !g[key] }));

        const renderGroup = (
          key: "active" | "pending" | "archived",
          label: string,
          tone: string,
          items: SurveyListItem[]
        ) => (
          <div className="survey-group">
            <button type="button" className="survey-group-toggle" onClick={() => toggleGroup(key)}>
              <span className={`survey-group-name ${tone}`}>
                {label} <em>({items.length})</em>
              </span>
              <span className="survey-group-caret">{openGroups[key] ? "▾" : "▸"}</span>
            </button>
            {openGroups[key] && (
              <div className="survey-group-scroll">
                {items.length === 0 ? (
                  <div className="empty-box small">해당하는 설문이 없습니다.</div>
                ) : (
                  items.map((item) => renderSurveyRow(item))
                )}
              </div>
            )}
          </div>
        );

        return (
          <div className="survey-list-panel">
            <div className="survey-list-head">
              <strong>📁 보관함</strong>
              <button className="text-muted" onClick={() => setShowList(false)}>닫기</button>
            </div>
            {surveyList.length === 0 && <div className="empty-box">저장된 설문이 없습니다.</div>}
            {renderGroup("active", "🟢 진행 중 · 응답 받는 중", "", active)}
            {renderGroup("pending", "🟡 답변 대기 · 아직 응답 없음", "pending", pending)}
            {renderGroup("archived", "📦 보관됨 · 응답 종료", "archived", archived)}
          </div>
        );
      })()}

      <div className="builder-layout">
        <aside className="builder-sidebar">
          <button className="builder-side-active">설문 기본정보</button>
          {survey.sections.map((section) => (
            <button
              key={section.id}
              className={section.id === selectedSectionId ? "builder-side-active" : ""}
              onClick={() => setSelectedSectionId(section.id)}
            >
              {section.showIf ? "[조건부] " : ""}{section.title || section.id}
            </button>
          ))}
          <button className="builder-side-add" onClick={addSection}>+ 섹션 추가</button>
        </aside>

        <section className="builder-main">
          <div className="builder-card">
            <h1>설문 기본정보</h1>

            <div className="share-link-box">
              <div className="share-link-head">
                <span className="share-link-label">응답자용 링크</span>
                <span className="share-link-note">
                  {survey.personalization?.enabled
                    ? survey.personalization.contractCodeDisabled
                      ? "계약ID 입력 화면이 꺼져 있어 조사대상 관리에서 발급한 개별 링크로만 응답할 수 있습니다."
                      : "공용 링크에서는 계약ID 입력 후 맞춤정보가 표시됩니다. 개별 링크도 함께 사용할 수 있습니다."
                    : "저장 후 접속할 수 있어요. 설문 ID를 바꾸면 링크도 바뀝니다."}
                </span>
              </div>
              {survey.personalization?.enabled && survey.personalization.contractCodeDisabled ? (
                <div className="share-link-row">
                  <a className="builder-btn primary" href={`/admin/targets?surveyId=${encodeURIComponent(survey.id)}`}>
                    조사대상 관리 (개별 링크 발급)
                  </a>
                </div>
              ) : survey.personalization?.enabled ? (
                <div className="share-link-row">
                  <input className="share-link-input" value={shareUrl} readOnly onFocus={(e) => e.target.select()} />
                  <button className="builder-btn secondary" type="button" onClick={copyShareUrl}>
                    공용 링크 복사
                  </button>
                  <a className="builder-btn secondary" href={`/survey/${survey.id}`} target="_blank" rel="noreferrer">
                    계약ID 화면 열기
                  </a>
                  <a className="builder-btn primary" href={`/admin/targets?surveyId=${encodeURIComponent(survey.id)}`}>
                    조사대상 관리
                  </a>
                </div>
              ) : (
                <div className="share-link-row">
                  <input className="share-link-input" value={shareUrl} readOnly onFocus={(e) => e.target.select()} />
                  <button className="builder-btn secondary" type="button" onClick={copyShareUrl}>
                    링크 복사
                  </button>
                  <a className="builder-btn primary" href={`/survey/${survey.id}`} target="_blank" rel="noreferrer">
                    열어보기
                  </a>
                </div>
              )}
            </div>

            <div className="builder-grid">
              <label>
                설문 ID
                <input value={survey.id} onChange={(event) => updateSurvey("id", toSlug(event.target.value))} />
              </label>
              <label>
                기관명
                <input value={survey.agency} onChange={(event) => updateSurvey("agency", event.target.value)} />
              </label>
              <label className="builder-col-span">
                설문 제목
                <input value={survey.title} onChange={(event) => updateSurvey("title", event.target.value)} />
              </label>
              <label className="builder-col-span">
                부제목
                <input value={survey.subtitle || ""} onChange={(event) => updateSurvey("subtitle", event.target.value)} />
              </label>
              <label className="builder-col-span">
                설문 설명
                <textarea value={survey.description} onChange={(event) => updateSurvey("description", event.target.value)} />
              </label>
              <label className="builder-col-span">
                안내문, 줄바꿈 기준
                <LineListTextarea
                  value={survey.notice}
                  onChange={(lines) => updateSurvey("notice", lines)}
                />
              </label>
              <div className="builder-col-span">
                설문 이미지 · 공문 (선택)
                <ImageManager
                  images={survey.images || []}
                  onChange={(next) => updateSurvey("images", next.length > 0 ? next : undefined)}
                />
              </div>
              <div className="builder-col-span">
                응답자 다운로드 자료 (선택 · 1개)
                <RespondentDownloadEditor
                  surveyId={survey.id}
                  password={password}
                  file={survey.respondentDownload}
                  onChange={(next) => updateSurvey("respondentDownload", next)}
                  onNotify={showToast}
                />
              </div>
              <label>
                응답 마감일시
                <input
                  placeholder="2026-08-07T23:59:59+09:00"
                  value={survey.endAt || ""}
                  onChange={(event) => updateSurvey("endAt", event.target.value)}
                />
              </label>
              <label className="builder-check">
                <input
                  type="checkbox"
                  checked={Boolean(survey.anonymous)}
                  onChange={(event) => updateSurvey("anonymous", event.target.checked)}
                />
                무기명 설문 (식별정보 미수집)
              </label>
              <label className="builder-check">
                <input
                  type="checkbox"
                  checked={Boolean(survey.personalization?.enabled)}
                  onChange={(event) => {
                    const enabled = event.target.checked;
                    setSurvey((prev) => ({
                      ...prev,
                      anonymous: enabled ? false : prev.anonymous,
                      personalization: {
                        ...prev.personalization,
                        enabled,
                        blocks: prev.personalization?.blocks?.length
                          ? prev.personalization.blocks
                          : makeDefaultPersonalizationBlocks(prev)
                      }
                    }));
                  }}
                />
                기업·과제별 맞춤형 설문
              </label>
              {survey.personalization?.enabled && (
                <>
                  <label className="builder-check">
                    <input
                      type="checkbox"
                      checked={Boolean(survey.personalization.contractCodeDisabled)}
                      onChange={(event) => updateSurvey("personalization", {
                        ...survey.personalization!,
                        contractCodeDisabled: event.target.checked
                      })}
                    />
                    계약ID 입력 화면 끄기 — 개별 링크로만 응답
                  </label>
                  <p className="builder-col-span personalized-access-help">
                    {survey.personalization.contractCodeDisabled
                      ? "계약ID나 관리번호를 입력해 기업 정보를 조회할 수 없습니다. 저장한 뒤 조사대상 엑셀을 등록해 개별 링크를 받으세요. 다시 켜면 엑셀도 다시 등록해야 합니다."
                      : "저장 후 공용 응답자 링크로 접속하면 계약ID 입력 화면이 먼저 표시됩니다. 조사대상 엑셀을 등록해야 계약ID로 조회할 수 있습니다."}
                  </p>
                </>
              )}
              <label className="builder-check">
                <input
                  type="checkbox"
                  checked={Boolean(survey.archived)}
                  onChange={(event) => updateSurvey("archived", event.target.checked)}
                />
                보관(종료) — 체크하면 저장 시 응답을 더 이상 받지 않음
              </label>
            </div>

            {survey.personalization?.enabled && (
              <PersonalizationBlockEditor
                survey={survey}
                password={password}
                onNotify={showToast}
                onHeldInfoLabelChange={(heldInfoLabel) => updateSurvey("personalization", {
                  ...survey.personalization!,
                  heldInfoLabel
                })}
                onSchemaChange={(excelSchema, blocks) => updateSurvey("personalization", {
                  ...survey.personalization!,
                  enabled: true,
                  excelSchema,
                  blocks
                })}
                onChange={(blocks) => updateSurvey("personalization", {
                  ...survey.personalization!,
                  enabled: true,
                  blocks,
                  companyVerification: blocks.some((block) => block.source === "company"),
                  contractVerification: blocks.some((block) => block.source === "contract"),
                  contractAfterQuestionId: undefined
                })}
              />
            )}
          </div>

          <div className="builder-card">
            <div className="builder-card-head">
              <div>
                <h2>{selectedSection.title}</h2>
                <p>섹션 정보와 문항을 설정합니다.</p>
              </div>
              <button className="builder-btn danger" onClick={() => removeSection(selectedSection.id)}>
                섹션 삭제
              </button>
            </div>

            <div className="builder-grid">
              <label>
                섹션 ID
                <input value={selectedSection.id} onChange={(event) => updateSection(selectedSection.id, { id: toSlug(event.target.value) })} />
              </label>
              <label className="builder-col-span">
                섹션 제목
                <input value={selectedSection.title} onChange={(event) => updateSection(selectedSection.id, { title: event.target.value })} />
              </label>
              <label className="builder-col-span">
                섹션 설명
                <textarea
                  className="builder-desc"
                  value={selectedSection.description || ""}
                  onChange={(event) => updateSection(selectedSection.id, { description: event.target.value })}
                />
              </label>
              <div className="builder-col-span">
                섹션 안내파일 (선택)
                <AttachmentEditor
                  surveyId={survey.id}
                  password={password}
                  files={selectedSection.attachments || []}
                  onChange={(attachments) => updateSection(selectedSection.id, {
                    attachments: attachments.length > 0 ? attachments : undefined
                  })}
                  onNotify={showToast}
                />
              </div>
              <div className="builder-col-span cond-editor">
                <label className="builder-check">
                  <input
                    type="checkbox"
                    checked={Boolean(selectedSection.showIf)}
                    disabled={priorSectionChoices.length === 0}
                    onChange={(event) =>
                      updateSection(selectedSection.id, {
                        showIf: event.target.checked
                          ? makeShowIfCondition(priorSectionChoices[0])
                          : undefined
                      })
                    }
                  />
                  조건부 표시 — 앞 섹션의 특정 답일 때만 이 섹션을 보여주기
                </label>
                {priorSectionChoices.length === 0 && (
                  <p className="question-desc">앞 섹션에 객관식(단일·복수선택) 문항이 있어야 조건을 걸 수 있어요.</p>
                )}
                {selectedSection.showIf && (
                  <ConditionEditor
                    condition={selectedSection.showIf}
                    availableQuestions={priorSectionChoices}
                    subjectLabel="섹션"
                    onChange={(showIf) => updateSection(selectedSection.id, { showIf })}
                  />
                )}
              </div>
            </div>

            <div className="question-toolbar">
              <span>문항 {selectedSection.questions.length}개</span>
              <div className="question-toolbar-actions">
                <button className="builder-btn secondary" onClick={() => addQuestion(selectedSection.id, "info")}>
                  + 안내·자료 블록
                </button>
                <button className="builder-btn primary" onClick={() => addQuestion(selectedSection.id)}>
                  + 응답 문항
                </button>
              </div>
            </div>

            <div className="builder-question-list">
              {selectedSection.questions.map((question, index) => (
                <QuestionEditor
                  key={`${selectedSection.id}-${index}-${question.id}`}
                  index={index}
                  question={question}
                  priorChoiceQuestions={priorChoiceQuestions(survey, question.id)}
                  surveyId={survey.id}
                  password={password}
                  onNotify={showToast}
                  onChange={(patch) => updateQuestion(selectedSection.id, index, patch)}
                  onRemove={() => removeQuestion(selectedSection.id, index)}
                  onMoveUp={() => moveQuestion(selectedSection.id, index, -1)}
                  onMoveDown={() => moveQuestion(selectedSection.id, index, 1)}
                  canMoveUp={index > 0}
                  canMoveDown={index < selectedSection.questions.length - 1}
                />
              ))}
              {selectedSection.questions.length === 0 && (
                <div className="empty-box">아직 문항이 없습니다. 문항 추가 버튼을 눌러 주세요.</div>
              )}
            </div>
          </div>
        </section>

        <aside className="builder-preview">
          <h2>미리보기</h2>
          <div className="preview-card">
            <div className="preview-badge">{survey.agency}</div>
            <h3>{survey.title}</h3>
            <p className="survey-description">{survey.description}</p>
            {survey.images && survey.images.length > 0 && (
              <div className="survey-images">
                {survey.images.map((image, index) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={`${image.url.slice(0, 24)}-${index}`} src={image.url} alt={image.caption || `이미지 ${index + 1}`} className="preview-image" />
                ))}
              </div>
            )}
            {survey.sections.map((section) => (
              <div className="preview-section" key={section.id}>
                <strong>{section.title}{section.showIf ? " · 조건부" : ""}</strong>
                {section.attachments && section.attachments.length > 0 && (
                  <span className="preview-attachment-count">안내파일 {section.attachments.length}개</span>
                )}
                {section.showIf && (
                  <div className="question-desc">
                    {conditionSummary(section.showIf)}
                  </div>
                )}
                {section.questions.map((question, questionIndex) => (
                  <div className="preview-question" key={`${section.id}-${questionIndex}-${question.id}`}>
                    {question.type === "info" && <span className="preview-info-tag">안내</span>}
                    {question.type === "file" && <span className="preview-file-tag">첨부</span>}
                    {question.title}
                    {question.required && <span> *</span>}
                    {question.showIf && <span className="preview-condition-tag"> · 조건부</span>}
                    {question.attachments && question.attachments.length > 0 && (
                      <span className="preview-condition-tag"> · 안내파일 {question.attachments.length}개</span>
                    )}
                  </div>
                ))}
              </div>
            ))}
            {survey.respondentDownload && (
              <div className="preview-download">
                <strong>마지막 단계 다운로드 자료</strong>
                <span>{survey.respondentDownload.name}</span>
              </div>
            )}
          </div>
        </aside>
      </div>

      {confirmState && (
        <div className="confirm-overlay" role="dialog" aria-modal="true">
          <div className="confirm-box">
            <h3 className="confirm-title">{confirmState.title}</h3>
            <p className="confirm-message">{confirmState.message}</p>
            <div className="confirm-actions">
              <button className="builder-btn secondary" onClick={() => setConfirmState(null)}>
                취소
              </button>
              <button
                className="builder-btn primary"
                onClick={() => {
                  const action = confirmState.onConfirm;
                  setConfirmState(null);
                  action();
                }}
              >
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

function QuestionEditor({
  index,
  question,
  priorChoiceQuestions,
  surveyId,
  password,
  onNotify,
  onChange,
  onRemove,
  onMoveUp,
  onMoveDown,
  canMoveUp,
  canMoveDown
}: {
  index: number;
  question: DraftQuestion;
  priorChoiceQuestions: SurveyQuestion[];
  surveyId: string;
  password: string;
  onNotify: (message: string) => void;
  onChange: (patch: Partial<DraftQuestion>) => void;
  onRemove: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  return (
    <div className="question-editor">
      <div className="question-editor-head">
        <strong>Q{index + 1}. {question.id}</strong>
        <div className="question-editor-actions">
          <button type="button" className="question-move-button" onClick={onMoveUp} disabled={!canMoveUp} title="한 칸 위로 이동">
            ↑ 위로
          </button>
          <button type="button" className="question-move-button" onClick={onMoveDown} disabled={!canMoveDown} title="한 칸 아래로 이동">
            ↓ 아래로
          </button>
          <button type="button" className="text-danger" onClick={onRemove}>삭제</button>
        </div>
      </div>

      <div className="builder-grid">
        <label>
          문항 ID
          <input value={question.id} onChange={(event) => onChange({ id: toSlug(event.target.value) })} />
        </label>
        <label>
          문항 유형
          <select
            value={question.type}
            onChange={(event) => {
              const type = event.target.value as QuestionType;
              onChange({ type, ...(type === "info" ? { required: false } : {}) });
            }}
          >
            {questionTypes.map((type) => (
              <option key={type.value} value={type.value}>{type.label}</option>
            ))}
          </select>
        </label>
        <label className="builder-col-span">
          문항 제목
          <input value={question.title} onChange={(event) => onChange({ title: event.target.value })} />
        </label>
        <label className="builder-col-span">
          {question.type === "info" ? "안내 설명" : "설명"}
          <textarea
            className="builder-desc"
            value={question.description || ""}
            onChange={(event) => onChange({ description: event.target.value })}
          />
        </label>
        <div className="builder-col-span">
          문항 이미지 (선택)
          <ImageManager
            images={question.images || []}
            onChange={(next) => onChange({ images: next.length > 0 ? next : undefined })}
          />
        </div>
        <div className="builder-col-span">
          {question.type === "info" ? "응답자 제공 파일 (선택)" : "문항 안내파일 (선택)"}
          <AttachmentEditor
            surveyId={surveyId}
            password={password}
            files={question.attachments || []}
            onChange={(attachments) => onChange({ attachments: attachments.length > 0 ? attachments : undefined })}
            onNotify={onNotify}
          />
        </div>
        {question.type !== "info" && (
          <label className="builder-check">
            <input
              type="checkbox"
              checked={Boolean(question.required)}
              onChange={(event) => onChange({ required: event.target.checked })}
            />
            필수 문항
          </label>
        )}

        <div className="builder-col-span cond-editor">
          <label className="builder-check">
            <input
              type="checkbox"
              checked={Boolean(question.showIf)}
              disabled={priorChoiceQuestions.length === 0}
              onChange={(event) =>
                onChange({
                  showIf: event.target.checked
                    ? makeShowIfCondition(priorChoiceQuestions[0])
                    : undefined
                })
              }
            />
            조건부 표시 — 앞 문항의 특정 답일 때만 이 문항을 보여주기 (분기)
          </label>
          {priorChoiceQuestions.length === 0 && (
            <p className="question-desc">앞에 객관식(단일·복수선택) 문항이 있어야 조건을 걸 수 있어요.</p>
          )}
          {question.showIf && (
            <ConditionEditor
              condition={question.showIf}
              availableQuestions={priorChoiceQuestions}
              subjectLabel="문항"
              onChange={(showIf) => onChange({ showIf })}
            />
          )}
        </div>

        {(question.type === "single" || question.type === "multiple" || question.type === "ranking") && (
          <label className="builder-col-span">
            선택지, 줄바꿈 기준
            <LineListTextarea
              value={question.options || []}
              onChange={(lines) => onChange({ options: lines })}
            />
          </label>
        )}

        {(question.type === "single" || question.type === "multiple") && (
          <label className="builder-check builder-col-span">
            <input
              type="checkbox"
              checked={Boolean(question.allowOther)}
              onChange={(event) => onChange({ allowOther: event.target.checked })}
            />
            &ldquo;기타(직접 입력)&rdquo; 항목 추가 — 선택하면 아래에 입력칸이 나타남
          </label>
        )}

        {question.type === "multiple" && (
          <>
            <label>
              최대 선택 개수 (0 = 제한 없음)
              <input
                type="number"
                min={0}
                value={question.maxSelections ?? 0}
                onChange={(event) => {
                  const n = Number(event.target.value);
                  onChange({ maxSelections: n > 0 ? n : undefined });
                }}
              />
            </label>
            <label>
              최소 선택 개수 (0 = 없음)
              <input
                type="number"
                min={0}
                value={question.minSelections ?? 0}
                onChange={(event) => {
                  const n = Number(event.target.value);
                  onChange({ minSelections: n > 0 ? n : undefined });
                }}
              />
            </label>
          </>
        )}

        {question.type === "ranking" && (
          <>
            <label>
              순위 개수 (예: 3 → 1·2·3순위)
              <input
                type="number"
                min={1}
                max={10}
                value={question.rankCount ?? 3}
                onChange={(event) => onChange({ rankCount: Math.max(1, Number(event.target.value)) })}
              />
            </label>
            <label className="builder-check builder-col-span">
              <input
                type="checkbox"
                checked={Boolean(question.requireAllRanks)}
                onChange={(event) => onChange({ requireAllRanks: event.target.checked })}
              />
              모든 순위 입력 필수 (필수 문항일 때 모든 순위를 채워야 통과)
            </label>
          </>
        )}

        {question.type === "matrix" && (
          <>
            <label className="builder-col-span">
              행 (평가 항목), 줄바꿈 기준
              <LineListTextarea
                placeholder={"매출액\n고용 인원\n수출액"}
                value={question.rows || []}
                onChange={(lines) => onChange({ rows: lines })}
              />
            </label>
            <label className="builder-col-span">
              열 (선택지), 줄바꿈 기준
              <LineListTextarea
                placeholder={"매우 낮음\n낮음\n보통\n높음\n매우 높음"}
                value={question.columns || []}
                onChange={(lines) => onChange({ columns: lines })}
              />
            </label>
            <label className="builder-check builder-col-span">
              <input
                type="checkbox"
                checked={Boolean(question.matrixMultiple)}
                onChange={(event) => onChange({ matrixMultiple: event.target.checked })}
              />
              여러 칸 선택 허용 (행·열 모두 중복 선택 가능 — 각 칸을 자유롭게 체크)
            </label>
            <label className="builder-check builder-col-span">
              <input
                type="checkbox"
                checked={Boolean(question.allowRowSkip)}
                onChange={(event) => onChange({ allowRowSkip: event.target.checked })}
              />
              미응답 행 허용 (필수여도 일부 행은 비워둘 수 있음)
            </label>
          </>
        )}

        {question.type === "grid" && (
          <>
            <label className="builder-col-span">
              행 (예: 회차·단계), 줄바꿈 기준
              <LineListTextarea
                placeholder={"1차\n2차\n3차"}
                value={question.rows || []}
                onChange={(lines) => onChange({ rows: lines })}
              />
            </label>
            <div className="builder-col-span">
              <GridColumnsEditor
                columns={question.gridColumns || []}
                onChange={(cols) => onChange({ gridColumns: cols })}
              />
            </div>
            <label className="builder-check builder-col-span">
              <input
                type="checkbox"
                checked={Boolean(question.requireAllCells)}
                onChange={(event) => onChange({ requireAllCells: event.target.checked })}
              />
              모든 칸 입력 필수 (필수 문항일 때 모든 행의 모든 칸을 채워야 통과)
            </label>
          </>
        )}

        {(question.type === "text" || question.type === "textarea" || question.type === "number") && (
          <>
            <label className="builder-col-span">
              입력 안내문
              <input value={question.placeholder || ""} onChange={(event) => onChange({ placeholder: event.target.value })} />
            </label>
            <label className="builder-col-span">
              파일명에 쓸 값 (선택)
              <select
                value={question.namePart ?? ""}
                onChange={(event) =>
                  onChange({ namePart: (event.target.value || undefined) as "project" | "company" | undefined })
                }
              >
                <option value="">사용 안 함</option>
                <option value="project">과제번호 자리</option>
                <option value="company">기업명 자리</option>
              </select>
            </label>
          </>
        )}

        {question.type === "scale" && (
          <>
            <label>
              최소값
              <input type="number" value={question.min || 1} onChange={(event) => onChange({ min: Number(event.target.value) })} />
            </label>
            <label>
              최대값
              <input type="number" value={question.max || 5} onChange={(event) => onChange({ max: Number(event.target.value) })} />
            </label>
            <label>
              최소 라벨
              <input value={question.minLabel || ""} onChange={(event) => onChange({ minLabel: event.target.value })} />
            </label>
            <label>
              최대 라벨
              <input value={question.maxLabel || ""} onChange={(event) => onChange({ maxLabel: event.target.value })} />
            </label>
          </>
        )}

        {question.type === "file" && (
          <>
            <label className="builder-col-span">
              허용 확장자, 쉼표 구분 (비우면 전체 허용)
              <input
                placeholder=".pdf, .xlsx, .xls"
                value={(question.accept || []).join(", ")}
                onChange={(event) =>
                  onChange({
                    accept: event.target.value
                      .split(",")
                      .map((item) => item.trim())
                      .filter(Boolean)
                      .map((item) => (item.startsWith(".") ? item : `.${item}`))
                  })
                }
              />
            </label>
            <label className="builder-col-span">
              파일명 라벨 (비우면 문항 제목 사용)
              <input
                placeholder="예: 서면실태조사표"
                value={question.fileLabel || ""}
                onChange={(event) => onChange({ fileLabel: event.target.value })}
              />
            </label>
            <label>
              최대 용량 (MB)
              <input
                type="number"
                min={1}
                max={100}
                value={question.maxSizeMB ?? 20}
                onChange={(event) => onChange({ maxSizeMB: Number(event.target.value) })}
              />
            </label>
            <label>
              최대 첨부 개수
              <input
                type="number"
                min={1}
                max={10}
                value={question.maxFiles ?? 1}
                onChange={(event) => onChange({ maxFiles: Number(event.target.value) })}
              />
            </label>
            <label className="builder-col-span">
              파일명에 쓸 값 (선택)
              <select
                value={question.namePart ?? ""}
                onChange={(event) =>
                  onChange({ namePart: (event.target.value || undefined) as "project" | "company" | undefined })
                }
              >
                <option value="">사용 안 함</option>
                <option value="project">과제번호 자리</option>
                <option value="company">기업명 자리</option>
              </select>
            </label>
          </>
        )}
      </div>
    </div>
  );
}

function makeShowIfCondition(question?: SurveyQuestion): ShowIfCondition {
  return {
    operator: "any",
    rules: [{ questionId: question?.id || "", values: [] }]
  };
}

function ConditionEditor({
  condition,
  availableQuestions,
  subjectLabel,
  onChange
}: {
  condition: ShowIfCondition;
  availableQuestions: SurveyQuestion[];
  subjectLabel: "문항" | "섹션";
  onChange: (condition: ShowIfCondition) => void;
}) {
  const storedRules = getConditionRules(condition);
  const rules: ShowIfRule[] = storedRules.length > 0
    ? storedRules
    : [{ questionId: availableQuestions[0]?.id || "", values: [] }];
  const operator = getConditionOperator(condition);
  const usedIds = new Set(rules.map((rule) => rule.questionId).filter(Boolean));
  const nextQuestion = availableQuestions.find((question) => !usedIds.has(question.id));

  function emit(nextRules: ShowIfRule[], nextOperator = operator) {
    onChange({ operator: nextOperator, rules: nextRules });
  }

  function updateRule(index: number, patch: Partial<ShowIfRule>) {
    emit(rules.map((rule, ruleIndex) => ruleIndex === index ? { ...rule, ...patch } : rule));
  }

  function removeRule(index: number) {
    if (rules.length <= 1) return;
    emit(rules.filter((_, ruleIndex) => ruleIndex !== index));
  }

  return (
    <div className="cond-body">
      {rules.length > 1 && (
        <label className="cond-operator">
          조건 간 연결
          <select value={operator} onChange={(event) => emit(rules, event.target.value === "all" ? "all" : "any")}>
            <option value="any">하나라도 충족 (OR)</option>
            <option value="all">모두 충족 (AND)</option>
          </select>
        </label>
      )}

      <div className="cond-rule-list">
        {rules.map((rule, index) => {
          const base = availableQuestions.find((question) => question.id === rule.questionId);
          return (
            <div className="cond-rule" key={`${rule.questionId}-${index}`}>
              <div className="cond-rule-head">
                <strong>조건 {index + 1}</strong>
                {rules.length > 1 && (
                  <button type="button" className="text-danger" onClick={() => removeRule(index)}>조건 삭제</button>
                )}
              </div>
              <label className="cond-field">
                기준 문항
                <select
                  value={rule.questionId}
                  onChange={(event) => updateRule(index, { questionId: event.target.value, values: [] })}
                >
                  {availableQuestions.map((question) => (
                    <option
                      key={question.id}
                      value={question.id}
                      disabled={question.id !== rule.questionId && usedIds.has(question.id)}
                    >
                      {question.id} — {question.title.slice(0, 36)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="cond-values">
                <span className="cond-values-label">이 답일 때 {subjectLabel} 표시:</span>
                {(base?.options || []).map((option) => {
                  const checked = rule.values.includes(option);
                  return (
                    <label className="cond-value" key={option}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(event) => {
                          const values = event.target.checked
                            ? [...rule.values, option]
                            : rule.values.filter((value) => value !== option);
                          updateRule(index, { values });
                        }}
                      />
                      {option}
                    </label>
                  );
                })}
                {base?.allowOther && (() => {
                  const label = otherLabelOf(base);
                  return (
                    <label className="cond-value">
                      <input
                        type="checkbox"
                        checked={rule.values.includes(label)}
                        onChange={(event) => {
                          const values = event.target.checked
                            ? [...rule.values, label]
                            : rule.values.filter((value) => value !== label);
                          updateRule(index, { values });
                        }}
                      />
                      {label}
                    </label>
                  );
                })()}
              </div>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="builder-btn secondary small cond-add-rule"
        disabled={!nextQuestion}
        onClick={() => nextQuestion && emit([...rules, { questionId: nextQuestion.id, values: [] }])}
      >
        + 기준 문항 추가
      </button>
      {rules.length > 1 && (
        <p className="cond-summary">현재 조건: {conditionSummary({ operator, rules })}</p>
      )}
    </div>
  );
}

function conditionSummary(condition: ShowIfCondition): string {
  const rules = getConditionRules(condition);
  if (rules.length === 0) return "조건 미설정";
  const connector = getConditionOperator(condition) === "all" ? " 그리고 " : " 또는 ";
  return rules
    .map((rule) => `${rule.questionId || "기준 미선택"} = ${rule.values.join(" / ") || "응답 미선택"}`)
    .join(connector);
}

function normalizeQuestion(question: DraftQuestion): DraftQuestion {
  const base = {
    ...question,
    options: undefined,
    min: undefined,
    max: undefined,
    minLabel: undefined,
    maxLabel: undefined,
    maxSelections: undefined,
    minSelections: undefined,
    rankCount: undefined,
    rows: undefined,
    columns: undefined,
    matrixMultiple: undefined,
    allowRowSkip: undefined,
    gridColumns: undefined,
    requireAllRanks: undefined,
    requireAllCells: undefined,
    namePart: question.namePart,
    accept: undefined,
    maxSizeMB: undefined,
    maxFiles: undefined,
    fileLabel: undefined
  } as DraftQuestion;

  if (question.type === "info") {
    return { ...base, required: false, namePart: undefined };
  }

  if (question.type === "single") {
    return {
      ...base,
      options: question.options && question.options.length > 0 ? question.options : ["선택지 1", "선택지 2"]
    };
  }

  if (question.type === "multiple") {
    return {
      ...base,
      options: question.options && question.options.length > 0 ? question.options : ["선택지 1", "선택지 2"],
      maxSelections: question.maxSelections,
      minSelections: question.minSelections
    };
  }

  if (question.type === "ranking") {
    return {
      ...base,
      options: question.options && question.options.length > 0 ? question.options : ["선택지 1", "선택지 2", "선택지 3"],
      rankCount: question.rankCount ?? 3,
      requireAllRanks: question.requireAllRanks
    };
  }

  if (question.type === "matrix") {
    return {
      ...base,
      rows: question.rows && question.rows.length > 0 ? question.rows : ["항목 1", "항목 2"],
      columns: question.columns && question.columns.length > 0 ? question.columns : ["매우 낮음", "낮음", "보통", "높음", "매우 높음"],
      matrixMultiple: question.matrixMultiple,
      allowRowSkip: question.allowRowSkip
    };
  }

  if (question.type === "grid") {
    return {
      ...base,
      rows: question.rows && question.rows.length > 0 ? question.rows : ["1차", "2차", "3차"],
      gridColumns:
        question.gridColumns && question.gridColumns.length > 0
          ? question.gridColumns.map((col) => ({ ...col, id: col.id ?? makeColId() }))
          : [
              { id: makeColId(), label: "연도", type: "text" as const },
              { id: makeColId(), label: "금액", type: "text" as const }
            ],
      requireAllCells: question.requireAllCells
    };
  }

  if (question.type === "scale") {
    return {
      ...base,
      min: question.min ?? 1,
      max: question.max ?? 5,
      minLabel: question.minLabel ?? "낮음",
      maxLabel: question.maxLabel ?? "높음"
    };
  }

  if (question.type === "file") {
    return {
      ...base,
      accept: question.accept ?? [],
      maxSizeMB: question.maxSizeMB ?? 20,
      maxFiles: question.maxFiles ?? 1,
      fileLabel: question.fileLabel
    };
  }

  return base;
}

function nextAvailableQuestionId(survey: SurveyConfig): string {
  const ids = new Set(survey.sections.flatMap((section) => section.questions.map((question) => question.id)));
  let nextNumber = survey.sections
    .flatMap((section) => section.questions)
    .reduce((max, question) => {
      const match = /^q(\d+)$/i.exec(question.id);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0) + 1;
  while (ids.has(`q${nextNumber}`)) nextNumber += 1;
  return `q${nextNumber}`;
}

function replaceConditionQuestionId(
  condition: ShowIfCondition | undefined,
  oldId: string,
  newId: string
): ShowIfCondition | undefined {
  if (!condition) return undefined;
  return {
    operator: getConditionOperator(condition),
    rules: getConditionRules(condition).map((rule) => ({
      ...rule,
      questionId: rule.questionId === oldId ? newId : rule.questionId
    }))
  };
}

/** 문항 ID를 바꿀 때 분기조건과 맞춤정보 블록의 참조도 함께 바꾼다. */
function renameQuestionId(
  survey: SurveyConfig,
  targetSectionIndex: number,
  targetQuestionIndex: number,
  newId: string
): SurveyConfig {
  const oldId = survey.sections[targetSectionIndex]?.questions[targetQuestionIndex]?.id;
  if (!oldId || oldId === newId) return survey;

  const sections = survey.sections.map((section, sectionIndex) => ({
    ...section,
    showIf: replaceConditionQuestionId(section.showIf, oldId, newId),
    questions: section.questions.map((question, questionIndex) => ({
      ...question,
      id: sectionIndex === targetSectionIndex && questionIndex === targetQuestionIndex ? newId : question.id,
      showIf: replaceConditionQuestionId(question.showIf, oldId, newId)
    }))
  }));
  const personalization = survey.personalization
    ? {
        ...survey.personalization,
        blocks: survey.personalization.blocks?.map((block) => ({
          ...block,
          afterQuestionId: block.afterQuestionId === oldId ? newId : block.afterQuestionId
        })),
        contractAfterQuestionId:
          survey.personalization.contractAfterQuestionId === oldId
            ? newId
            : survey.personalization.contractAfterQuestionId
      }
    : undefined;
  return { ...survey, sections, personalization };
}

/** 구버전 또는 편집 중 생성된 중복 ID는 첫 문항을 유지하고 이후 문항만 안전한 ID로 교체한다. */
function repairDuplicateQuestionIds(config: SurveyConfig): { config: SurveyConfig; changed: boolean } {
  const used = new Set<string>();
  let changed = false;
  const sections = config.sections.map((section) => ({
    ...section,
    questions: section.questions.map((question) => {
      let id = question.id?.trim() || nextAvailableQuestionId(config);
      if (!id || used.has(id)) {
        const base = id || "q";
        let suffix = 2;
        while (used.has(`${base}_${suffix}`)) suffix += 1;
        id = `${base}_${suffix}`;
        changed = true;
      }
      used.add(id);
      return id === question.id ? question : { ...question, id };
    })
  }));
  return changed ? { config: { ...config, sections }, changed } : { config, changed };
}

/**
 * 줄바꿈으로 여러 항목을 입력받는 textarea.
 * 편집 중에는 입력한 텍스트(빈 줄 포함)를 그대로 유지하고,
 * 부모에는 앞뒤 공백을 없애고 빈 줄을 제거한 배열만 전달한다.
 * (기존 방식은 타이핑 즉시 빈 줄을 지워 엔터로 새 항목 추가가 안 되는 버그가 있었음)
 */
function LineListTextarea({
  value,
  onChange,
  placeholder
}: {
  value: string[];
  onChange: (lines: string[]) => void;
  placeholder?: string;
}) {
  const joined = value.join("\n");
  const [text, setText] = useState(joined);

  useEffect(() => {
    const parsed = text.split("\n").map((line) => line.trim()).filter(Boolean).join("\n");
    if (parsed !== joined) setText(joined);
    // joined(외부 값)가 바뀔 때만 동기화한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined]);

  return (
    <textarea
      value={text}
      placeholder={placeholder}
      onChange={(event) => {
        setText(event.target.value);
        onChange(event.target.value.split("\n").map((line) => line.trim()).filter(Boolean));
      }}
    />
  );
}

function toSlug(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9가-힣_-]+/gi, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** 조건부 표시의 기준이 될 수 있는 문항: 대상 문항보다 앞에 있는 단일·복수 선택 문항 */
function priorChoiceQuestions(survey: SurveyConfig, targetId: string): SurveyQuestion[] {
  const flat = survey.sections.flatMap((s) => s.questions);
  const idx = flat.findIndex((q) => q.id === targetId);
  const scope = idx < 0 ? flat : flat.slice(0, idx);
  return scope.filter((q) => (q.type === "single" || q.type === "multiple") && (q.options?.length || 0) > 0);
}

/** 섹션 조건은 순환 분기를 막기 위해 해당 섹션보다 앞선 섹션의 문항만 기준으로 삼는다. */
function priorChoiceQuestionsForSection(survey: SurveyConfig, sectionId: string): SurveyQuestion[] {
  const sectionIndex = survey.sections.findIndex((section) => section.id === sectionId);
  const earlierSections = sectionIndex < 0 ? [] : survey.sections.slice(0, sectionIndex);
  return earlierSections
    .flatMap((section) => section.questions)
    .filter((question) =>
      (question.type === "single" || question.type === "multiple") && (question.options?.length || 0) > 0
    );
}

/** 새 열에 부여할 고정 id 생성 */
function makeColId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `col_${Math.random().toString(36).slice(2)}_${Date.now()}`;
}

/** 입력형 표(grid)의 열들을 편집하는 UI. 열 이름·유형·드롭다운 선택지를 자유롭게 수정 */
function GridColumnsEditor({
  columns,
  onChange
}: {
  columns: GridColumn[];
  onChange: (cols: GridColumn[]) => void;
}) {
  function update(index: number, patch: Partial<GridColumn>) {
    onChange(columns.map((col, i) => (i === index ? { ...col, ...patch } : col)));
  }
  function remove(index: number) {
    onChange(columns.filter((_, i) => i !== index));
  }
  function move(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= columns.length) return;
    const next = [...columns];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  }
  function add() {
    onChange([...columns, { id: makeColId(), label: "", type: "text" }]);
  }

  return (
    <div>
      <div className="grid-cols-head">
        <span>열 (입력 필드) — 각 열의 이름을 자유롭게 지을 수 있어요</span>
        <button type="button" className="builder-btn secondary small" onClick={add}>
          + 열 추가
        </button>
      </div>
      {columns.length === 0 && (
        <p className="question-desc">
          열을 추가해 주세요. 예) 연도(단답), 금액(숫자), 구분(드롭다운: 실적·예상)
        </p>
      )}
      {columns.map((col, index) => (
        <div className="grid-col-editor" key={col.id ?? `idx-${index}`}>
          <div className="grid-col-editor-head">
            <span className="grid-col-num">열 {index + 1}</span>
            <div className="grid-col-move">
              <button type="button" className="builder-btn secondary small" onClick={() => move(index, -1)} disabled={index === 0}>←</button>
              <button type="button" className="builder-btn secondary small" onClick={() => move(index, 1)} disabled={index === columns.length - 1}>→</button>
              <button type="button" className="builder-btn danger small" onClick={() => remove(index)}>삭제</button>
            </div>
          </div>
          <label className="grid-col-field">
            열 이름
            <input
              className="grid-col-label"
              value={col.label}
              placeholder="예: 투자유치 연도 / 실적·예상 / 소요자금"
              onChange={(e) => update(index, { label: e.target.value })}
            />
          </label>
          <label className="grid-col-field">
            입력 방식
            <select
              className="grid-col-type"
              value={col.type}
              onChange={(e) => update(index, { type: e.target.value as GridColumn["type"] })}
            >
              <option value="text">단답형</option>
              <option value="number">숫자</option>
              <option value="select">드롭다운</option>
            </select>
          </label>
          {col.type === "select" && (
            <label className="grid-col-field">
              드롭다운 선택지, 줄바꿈 기준 (예: 실적 / 예상)
              <LineListTextarea value={col.options || []} onChange={(lines) => update(index, { options: lines })} />
            </label>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * 이미지 파일을 캔버스로 리사이즈해서 data URL(JPEG/PNG)로 변환한다.
 * Firestore 문서 용량(1MB)을 넘지 않도록 긴 변 기준 최대 1600px로 축소한다.
 */
async function fileToResizedDataUrl(file: File, maxEdge = 1600, quality = 0.72): Promise<string> {
  const dataUrl: string = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("파일을 읽지 못했습니다."));
    reader.readAsDataURL(file);
  });

  // GIF·SVG 등은 리사이즈하지 않고 원본 data URL 사용
  if (!/^data:image\/(png|jpeg|jpg|webp);/i.test(dataUrl)) return dataUrl;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new window.Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("이미지를 불러오지 못했습니다."));
    el.src = dataUrl;
  });

  const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
  if (scale >= 1 && dataUrl.length < 400_000) return dataUrl; // 이미 작으면 그대로

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return dataUrl;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

/** 이미지 목록 관리 UI (URL 붙여넣기 + 파일 업로드/리사이즈). 설문 설명·문항 공용 */
function ImageManager({
  images,
  onChange
}: {
  images: SurveyImage[];
  onChange: (next: SurveyImage[]) => void;
}) {
  const [urlInput, setUrlInput] = useState("");
  const [busy, setBusy] = useState(false);

  function addUrl() {
    const url = urlInput.trim();
    if (!url) return;
    onChange([...images, { url }]);
    setUrlInput("");
  }

  async function addFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setBusy(true);
    try {
      const added: SurveyImage[] = [];
      for (const file of Array.from(fileList)) {
        if (!file.type.startsWith("image/")) continue;
        const url = await fileToResizedDataUrl(file);
        added.push({ url, caption: "" });
      }
      if (added.length > 0) onChange([...images, ...added]);
    } finally {
      setBusy(false);
    }
  }

  function updateCaption(index: number, caption: string) {
    const next = images.map((img, i) => (i === index ? { ...img, caption } : img));
    onChange(next);
  }

  function remove(index: number) {
    onChange(images.filter((_, i) => i !== index));
  }

  function move(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= images.length) return;
    const next = [...images];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  }

  return (
    <div className="image-manager">
      {images.length > 0 && (
        <div className="image-list">
          {images.map((image, index) => (
            <div className="image-item" key={`${image.url.slice(0, 32)}-${index}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image.url} alt={image.caption || `이미지 ${index + 1}`} className="image-thumb" />
              <div className="image-meta">
                <input
                  className="image-caption"
                  placeholder="이미지 설명(선택)"
                  value={image.caption || ""}
                  onChange={(e) => updateCaption(index, e.target.value)}
                />
                <div className="image-actions">
                  <button type="button" className="builder-btn secondary small" onClick={() => move(index, -1)} disabled={index === 0}>↑</button>
                  <button type="button" className="builder-btn secondary small" onClick={() => move(index, 1)} disabled={index === images.length - 1}>↓</button>
                  <button type="button" className="builder-btn danger small" onClick={() => remove(index)}>삭제</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="image-add-row">
        <label className="builder-btn secondary small image-upload-btn">
          {busy ? "처리 중…" : "이미지 업로드"}
          <input
            type="file"
            accept="image/*"
            multiple
            style={{ display: "none" }}
            disabled={busy}
            onChange={(e) => {
              void addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
        <input
          className="image-url-input"
          placeholder="또는 이미지 URL 붙여넣기"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addUrl();
            }
          }}
        />
        <button type="button" className="builder-btn secondary small" onClick={addUrl}>URL 추가</button>
      </div>
      <p className="image-hint">업로드한 이미지는 긴 변 1600px로 자동 축소됩니다. 큰 공문은 URL 링크를 권장합니다.</p>
    </div>
  );
}

const RESPONDENT_DOWNLOAD_MAX_BYTES = 50 * 1024 * 1024;
const MAX_GUIDANCE_FILES = 10;

async function uploadSurveyMaterial(
  surveyId: string,
  password: string,
  selected: File
): Promise<SurveyDownloadFile> {
  const ticketResponse = await fetch("/api/admin/download-file", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-admin-password": password },
    body: JSON.stringify({
      survey_id: surveyId,
      filename: selected.name,
      content_type: selected.type || "application/octet-stream",
      size: selected.size
    })
  });
  const ticket = (await ticketResponse.json()) as {
    ok?: boolean;
    message?: string;
    upload_url?: string;
    path?: string;
    content_type?: string;
  };
  if (!ticketResponse.ok || !ticket.ok || !ticket.upload_url || !ticket.path) {
    throw new Error(ticket.message || "파일 업로드를 준비하지 못했습니다.");
  }

  const uploadResponse = await fetch(ticket.upload_url, {
    method: "PUT",
    headers: { "Content-Type": ticket.content_type || selected.type || "application/octet-stream" },
    body: selected
  });
  if (!uploadResponse.ok) throw new Error("파일 업로드에 실패했습니다.");

  return {
    path: ticket.path,
    name: selected.name,
    size: selected.size,
    type: selected.type || "application/octet-stream"
  };
}

/** 섹션·문항 설명에 붙이는 응답자용 안내파일 목록 편집기. */
function AttachmentEditor({
  surveyId,
  password,
  files,
  onChange,
  onNotify
}: {
  surveyId: string;
  password: string;
  files: SurveyDownloadFile[];
  onChange: (next: SurveyDownloadFile[]) => void;
  onNotify: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);

  async function upload(selected: File | undefined) {
    if (!selected) return;
    if (!surveyId.trim()) {
      onNotify("설문 ID를 먼저 입력해 주세요.");
      return;
    }
    if (files.length >= MAX_GUIDANCE_FILES) {
      onNotify(`안내파일은 섹션 또는 문항마다 최대 ${MAX_GUIDANCE_FILES}개까지 등록할 수 있습니다.`);
      return;
    }
    if (selected.size <= 0 || selected.size > RESPONDENT_DOWNLOAD_MAX_BYTES) {
      onNotify("안내파일은 파일당 50MB 이하만 등록할 수 있습니다.");
      return;
    }

    setBusy(true);
    try {
      const uploaded = await uploadSurveyMaterial(surveyId, password, selected);
      onChange([...files, uploaded]);
      onNotify("안내파일을 등록했습니다. 설문 저장을 눌러 반영해 주세요.");
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "파일 업로드에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="respondent-download-editor guidance-file-editor">
      {files.length > 0 ? (
        <div className="guidance-file-list">
          {files.map((file, index) => (
            <div className="respondent-download-file" key={`${file.path}-${index}`}>
              <div>
                <strong>{file.name}</strong>
                <span>{formatBuilderFileSize(file.size)}</span>
              </div>
              <button
                type="button"
                className="builder-btn danger small"
                onClick={() => onChange(files.filter((_, fileIndex) => fileIndex !== index))}
                disabled={busy}
              >
                제거
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="image-hint">등록한 파일은 해당 섹션 또는 문항 바로 아래에서 응답자가 확인·다운로드할 수 있습니다.</p>
      )}
      <label className="builder-btn secondary small respondent-download-upload">
        {busy ? "업로드 중…" : "+ 안내파일 추가"}
        <input
          type="file"
          accept=".pdf,.hwp,.hwpx,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip"
          style={{ display: "none" }}
          disabled={busy || files.length >= MAX_GUIDANCE_FILES}
          onChange={(event) => {
            void upload(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </label>
      <p className="image-hint">PDF·한글·Word·Excel·PowerPoint·ZIP, 파일당 최대 50MB · 최대 10개</p>
    </div>
  );
}

/** 설문 마지막에 노출할 자료 1개를 Firebase Storage에 업로드한다. */
function RespondentDownloadEditor({
  surveyId,
  password,
  file,
  onChange,
  onNotify
}: {
  surveyId: string;
  password: string;
  file?: SurveyDownloadFile;
  onChange: (next: SurveyDownloadFile | undefined) => void;
  onNotify: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);

  async function upload(selected: File | undefined) {
    if (!selected) return;
    if (!surveyId.trim()) {
      onNotify("설문 ID를 먼저 입력해 주세요.");
      return;
    }
    if (selected.size <= 0 || selected.size > RESPONDENT_DOWNLOAD_MAX_BYTES) {
      onNotify("다운로드 자료는 50MB 이하 파일만 등록할 수 있습니다.");
      return;
    }

    setBusy(true);
    try {
      onChange(await uploadSurveyMaterial(surveyId, password, selected));
      onNotify("응답자 다운로드 자료를 등록했습니다. 설문 저장을 눌러 반영해 주세요.");
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "파일 업로드에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="respondent-download-editor">
      {file ? (
        <div className="respondent-download-file">
          <div>
            <strong>{file.name}</strong>
            <span>{formatBuilderFileSize(file.size)}</span>
          </div>
          <button type="button" className="builder-btn danger small" onClick={() => onChange(undefined)} disabled={busy}>
            제거
          </button>
        </div>
      ) : (
        <p className="image-hint">등록하면 실제 응답 화면의 마지막 단계 하단에 다운로드 버튼이 표시됩니다.</p>
      )}
      <label className="builder-btn secondary small respondent-download-upload">
        {busy ? "업로드 중…" : file ? "파일 교체" : "파일 업로드"}
        <input
          type="file"
          accept=".pdf,.hwp,.hwpx,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip"
          style={{ display: "none" }}
          disabled={busy}
          onChange={(event) => {
            void upload(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </label>
      <p className="image-hint">PDF·한글·Word·Excel·PowerPoint·ZIP, 최대 50MB</p>
    </div>
  );
}

function formatBuilderFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}
