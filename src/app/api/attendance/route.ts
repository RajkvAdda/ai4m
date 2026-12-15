import { NextResponse } from "next/server";

// Proxies the Saral attendance API so the credentials stay on the server.
// GET /api/attendance?fromDate=yyyy-MM-dd&toDate=yyyy-MM-dd
const toApiDate = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y}`;
};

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

    const url = `${baseUrl}?FromDate=${toApiDate(fromDate)}&ToDate=${toApiDate(toDate)}`;
    const res = await fetch(url, {
      headers: { requestid: requestId, dbs },
      cache: "no-store",
    });
    if (!res.ok) {
      return NextResponse.json(
        { error: `Attendance API responded with ${res.status}` },
        { status: 502 },
      );
    }
    const data = await res.json();
    return NextResponse.json({ data });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
