import { NextResponse } from "next/server";

// Proxies the Saral attendance API so the credentials stay on the server.
// GET /api/attendance?fromDate=yyyy-MM-dd&toDate=yyyy-MM-dd
// The upstream API rejects ranges over 31 days, so longer ranges are split.
const MAX_DAYS = 31;
const DAY_MS = 86_400_000;

const toApiDate = (d: Date) => d.toISOString().slice(0, 10); // yyyy-MM-dd

const parseIso = (iso: string) => new Date(`${iso}T00:00:00Z`);

// Display names for upstream codes (e.g. MCL -> Leave).
const CODE_LABELS: Record<string, string> = { MCL: "Leave" };
const relabel = (v: unknown) =>
  typeof v === "string"
    ? v.replace(/\b[A-Z]+\b/g, (m) => CODE_LABELS[m] ?? m)
    : v;
const normalizeDay = (d: unknown) => {
  const day = d as Record<string, unknown>;
  return {
    ...day,
    firstHalf: relabel(day.firstHalf),
    secondHalf: relabel(day.secondHalf),
    status: relabel(day.status),
  };
};

type Emp = { refNo: string; empName: string; days: unknown[] };

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const fromDate = searchParams.get("fromDate");
    const toDate = searchParams.get("toDate");
    const isoRe = /^\d{4}-\d{2}-\d{2}$/;
    if (!fromDate || !toDate || !isoRe.test(fromDate) || !isoRe.test(toDate)) {
      return NextResponse.json(
        { error: "fromDate and toDate (yyyy-MM-dd) are required" },
        { status: 400 },
      );
    }

    const baseUrl = process.env.ATTENDANCE_API_URL;
    const requestId = process.env.ATTENDANCE_REQUEST_ID;
    const dbs = process.env.ATTENDANCE_DBS;
    if (!baseUrl || !requestId || !dbs) {
      return NextResponse.json(
        { error: "Attendance API is not configured" },
        { status: 500 },
      );
    }

    const end = parseIso(toDate);
    const chunks: [Date, Date][] = [];
    for (let s = parseIso(fromDate); s <= end; ) {
      const e = new Date(
        Math.min(s.getTime() + (MAX_DAYS - 1) * DAY_MS, end.getTime()),
      );
      chunks.push([s, e]);
      s = new Date(e.getTime() + DAY_MS);
    }

    const merged = new Map<string, Emp>();
    for (const [s, e] of chunks) {
      const res = await fetch(
        `${baseUrl}?FromDate=${toApiDate(s)}&ToDate=${toApiDate(e)}`,
        { headers: { "request-id": requestId, dbs } },
      );
      console.log(
        `Attendance API request ${baseUrl}?FromDate=${toApiDate(s)}&ToDate=${toApiDate(e)}`,
        requestId,
        dbs,
        res,
      );
      if (!res.ok) {
        return NextResponse.json(
          { error: `Attendance API responded with ${res.status}` },
          { status: 502 },
        );
      }
      const json = await res.json();
      console.log(
        `Attendance API returned ${JSON.stringify(json)}`,
        `${baseUrl}?FromDate=${toApiDate(s)}&ToDate=${toApiDate(e)}`,
        requestId,
        dbs,
      );
      // Upstream wraps rows as { result: [...] }; accept a bare array too.
      const rows: Emp[] = Array.isArray(json) ? json : (json?.result ?? []);
      for (const emp of rows) {
        const key = String(emp.refNo);
        const days = (emp.days ?? []).map(normalizeDay);
        const prev = merged.get(key);
        if (prev) prev.days.push(...days);
        else merged.set(key, { ...emp, days });
      }
    }

    return NextResponse.json({ data: [...merged.values()] });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
