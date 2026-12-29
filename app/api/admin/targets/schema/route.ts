import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { guardAdmin } from "@/lib/admin-auth";
import { detectExcelTable, listColumnValues, suggestKeyColumns } from "@/lib/target-excel-reader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = guardAdmin(request);
  if (denied) return denied;
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ ok: false, message: "엑셀 파일이 필요합니다." }, { status: 400 });
    const buffer = Buffer.from(await file.arrayBuffer());
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    const table = detectExcelTable(workbook);
    if (!table) return NextResponse.json({ ok: false, message: "열 이름이 있는 표를 찾지 못했습니다." }, { status: 400 });
    const values = listColumnValues(table);
    const columns = table.columns.map(({ key, sourceHeader }) => ({ key, sourceHeader, values: values[key] }));
    return NextResponse.json({
      ok: true,
      sheetName: table.sheet.name,
      headerRow: table.headerRow,
      columns,
      suggested: suggestKeyColumns(table.columns)
    });
  } catch (error) {
    console.error("[target-schema]", error);
    return NextResponse.json({ ok: false, message: "엑셀을 읽지 못했습니다. 암호가 없는 .xlsx 파일인지 확인해 주세요." }, { status: 400 });
  }
}
