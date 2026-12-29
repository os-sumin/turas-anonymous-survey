import { NextResponse } from "next/server";
import { guardAdmin } from "@/lib/admin-auth";
import { isFirebaseConfigured } from "@/lib/firebase-admin";
import { loadSurveyConfig } from "@/lib/survey-store";
import {
  buildHeaders,
  createDownloadUrl,
  formatAnswer,
  getResponseCount,
  isFileAnswer,
  listResponses
} from "@/lib/response-store";
import { getEffectiveEndAt } from "@/lib/survey-utils";
import type { UploadedFile } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 특정 설문의 응답 현황 + 목록 */
export async function GET(request: Request) {
  const denied = guardAdmin(request);
    if (denied) return denied;

  try {
    if (!isFirebaseConfigured()) {
      return NextResponse.json({ ok: false, message: "Firebase가 설정되지 않았습니다." }, { status: 503 });
    }

    const surveyId = new URL(request.url).searchParams.get("surveyId");
    if (!surveyId) {
      return NextResponse.json({ ok: false, message: "surveyId가 없습니다." }, { status: 400 });
    }

    const config = await loadSurveyConfig(surveyId);
    if (!config) {
      return NextResponse.json({ ok: false, message: "설문을 찾을 수 없습니다." }, { status: 404 });
    }

    const [count, records] = await Promise.all([
      getResponseCount(surveyId),
      listResponses(surveyId, 300)
    ]);

    const headers = buildHeaders(config);

    // 첨부파일에는 다운로드 URL을 붙인다
    const rows = await Promise.all(
      records.map(async (record) => {
        const cells: Record<string, { text: string; files?: { name: string; url: string | null }[] }> = {};

        for (const header of headers) {
          const value = record.answers[header.id];

          if (isFileAnswer(value)) {
            const files = await Promise.all(
              (value as UploadedFile[]).map(async (file) => ({
                name: file.name,
                url: await createDownloadUrl(file.path, 1)
              }))
            );
            cells[header.id] = { text: formatAnswer(value), files };
          } else {
            cells[header.id] = { text: formatAnswer(value) };
          }
        }

        return {
          responseId: record.responseId,
          submittedAt: record.submittedAt,
          target: record.target
            ? {
                targetId: record.target.targetId,
                companyId: record.target.companyId,
                projectId: record.target.projectId,
                contractId: record.target.contractId,
                companyName: record.target.company.name,
                projectName: record.target.contract.projectName
              }
            : null,
          cells
        };
      })
    );

    return NextResponse.json({
      ok: true,
      survey: {
        id: config.id,
        title: config.title,
        agency: config.agency,
        endAt: getEffectiveEndAt(config),
        personalized: Boolean(config.personalization?.enabled)
      },
      count,
      headers,
      rows,
      truncated: records.length >= 300
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ ok: false, message: "조회 중 오류가 발생했습니다." }, { status: 500 });
  }
}
