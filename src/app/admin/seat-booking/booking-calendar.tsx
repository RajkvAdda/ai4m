"use client";

import React, { useState, useEffect, useRef, useMemo } from "react";
import { format, isToday } from "date-fns";
import { Card } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { CalendarOff, Loader, Trash2 } from "lucide-react";
import { cn, formatUserName, displayDateTime, getDateFormat, isSameDay } from "@/lib/utils";
import { isAdminUser } from "@/lib/admin";
import { IUser } from "@/types/user";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import { IUserActivity } from "@/types/userActivity";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { H5 } from "@/components/ui/typography";
import { useSession } from "next-auth/react";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Booking {
  _id: string;
  userId: string;
  seatId: string;
  seatNumber: number;
  startDate: string;
  status: string;
}

interface CalendarStats {
  totalSeats: number;
}

interface BookingCalendarProps {
  startDate: Date;
  endDate: Date;
  refreshKey: number;
  onCellClick: (userId: string, date: string) => void;
  users: IUser[];
  days: Date[];
  stats: CalendarStats;
  isUserView?: boolean;
}

// ─── Pure helpers (no hooks) ──────────────────────────────────────────────────

const isWeekend = (date: Date) => {
  const day = date.getDay();
  return day === 0 || day === 6;
};

const formatWeekday = (date: Date) => format(date, "EEE");
const formatDayMonth = (date: Date) => format(date, "d MMM");

/** Builds a status string like "LEAVE_BY_ADMIN" or "LEAVE_BY_USER". */
const buildStatusKey = (base: string, isAdmin: boolean) =>
  isAdmin ? `${base}_BY_ADMIN` : `${base}_BY_USER`;

/** Returns a new Date with time stripped to midnight. */
const toMidnight = (date: Date) => {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
};

/**
 * Matches seat book/cancel activity statuses counted in the "User's Activity This
 * Month" widget: USER_ and AUTO_ (waiting-list promotion) prefixed only — admin-
 * initiated book/cancel actions are intentionally excluded from this user-facing summary.
 */
const BOOK_CANCEL_STATUS_RE = /^(USER|AUTO)_(BOOKED_SEAT|CANCELLED_BOOKING)$/;

/** "booked" for any *_BOOKED_SEAT status (including auto-booked from the waiting list), "cancelled" otherwise. */
const getBookCancelKind = (status: string): "booked" | "cancelled" =>
  status.endsWith("_CANCELLED_BOOKING") ? "cancelled" : "booked";

/** Who performed the action, derived from the status prefix. */
const getBookCancelActor = (status: string): "Auto" | "User" =>
  status.startsWith("AUTO_") ? "Auto" : "User";

// ─── ConfirmPopover ───────────────────────────────────────────────────────────

/**
 * Small anchored "are you sure?" popover, used in place of a full-screen modal
 * for quick destructive confirmations. `open`/`onOpenChange` are optional — pass
 * them when the trigger itself is conditionally rendered (e.g. shown on hover),
 * so the parent can keep the trigger mounted while the popover is open.
 */
function ConfirmPopover({
  trigger,
  title,
  description,
  confirmLabel = "Confirm",
  onConfirm,
  open: openProp,
  onOpenChange,
}: {
  trigger: React.ReactNode;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  onConfirm: () => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = openProp ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild onClick={(e) => e.stopPropagation()}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent
        className="w-64 p-3"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="text-sm font-semibold text-gray-900">{title}</p>
        <p className="mt-1 text-xs text-gray-600">{description}</p>
        <div className="mt-3 flex justify-end gap-2">
          <button
            onClick={() => setOpen(false)}
            className="rounded-md border px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100"
          >
            Cancel
          </button>
          <button
            onClick={() => {
              setOpen(false);
              onConfirm();
            }}
            className="rounded-md bg-red-500 px-2 py-1 text-xs font-medium text-white hover:bg-red-600"
          >
            {confirmLabel}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ─── BookingCalendar ──────────────────────────────────────────────────────────

export function BookingCalendar({
  startDate,
  endDate,
  refreshKey,
  onCellClick,
  users,
  days,
  stats,
  isUserView = false,
}: BookingCalendarProps) {
  const { toast } = useToast();
  const { data: session } = useSession();
  const isAdmin = useMemo(
    () =>
      isAdminUser({
        email: session?.user?.email,
        role: session?.user?.role,
      }),
    [session?.user?.email, session?.user?.role],
  );

  const [bookings, setBookings] = useState<Booking[]>([]);
  const [userActivities, setUserActivities] = useState<IUserActivity[]>([]);
  const [attendance, setAttendance] = useState<AttendanceDay[]>([]);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const [markingHoliday, setMarkingHoliday] = useState<string | null>(null);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [hoveredUserId, setHoveredUserId] = useState<string | null>(null);
  const [deleteConfirmUserId, setDeleteConfirmUserId] = useState<
    string | null
  >(null);

  const todayRef = useRef<HTMLTableCellElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const hasLoadedOnceRef = useRef(false);
  const autoScrolledRangeRef = useRef<string | null>(null);

  // ── Precomputed O(1) lookup maps ──────────────────────────────────────────

  /** "userId|dateKey" → Booking */
  const bookingLookup = useMemo(() => {
    const map = new Map<string, Booking>();
    for (const b of bookings) {
      map.set(`${b.userId}|${getDateFormat(new Date(b.startDate))}`, b);
    }
    return map;
  }, [bookings]);

  /** "userId|dateKey" → IUserActivity[] */
  const activityLookup = useMemo(() => {
    const map = new Map<string, IUserActivity[]>();
    for (const a of userActivities) {
      const key = `${a.userId}|${a.date}`;
      const existing = map.get(key);
      if (existing) existing.push(a);
      else map.set(key, [a]);
    }
    return map;
  }, [userActivities]);

  /** "refNo|dateKey" → attendance day */
  const attendanceLookup = useMemo(() => {
    const map = new Map<string, AttendanceDay>();
    for (const d of attendance) map.set(`${d.refNo}|${d.date}`, d);
    return map;
  }, [attendance]);

  /** dateKey → total bookings that day */
  const dayTotalMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of bookings) {
      const key = getDateFormat(new Date(b.startDate));
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [bookings]);

  /** userId → total bookings */
  const userTotalMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of bookings) {
      map.set(b.userId, (map.get(b.userId) ?? 0) + 1);
    }
    return map;
  }, [bookings]);

  /**
   * userId → booked/cancelled counts + activities, for the visible month.
   * Includes user-, admin-, and auto- (waiting-list promotion) initiated book/cancel
   * activity, and only counts the LATEST activity per day per user — a same-day
   * book → cancel → book sequence should only count as its final state, not all three.
   */
  const userBookCancelMap = useMemo(() => {
    // userId → date → latest qualifying activity for that day
    const latestByUserDate = new Map<string, Map<string, IUserActivity>>();

    for (const a of userActivities) {
      if (!BOOK_CANCEL_STATUS_RE.test(a.status)) continue;
      let byDate = latestByUserDate.get(a.userId);
      if (!byDate) {
        byDate = new Map();
        latestByUserDate.set(a.userId, byDate);
      }
      const existing = byDate.get(a.date);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const time = new Date((a as any).createdAt).getTime();
      const existingTime = existing
        ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
          new Date((existing as any).createdAt).getTime()
        : -Infinity;
      if (time >= existingTime) byDate.set(a.date, a);
    }

    const map = new Map<
      string,
      { booked: number; cancelled: number; activities: IUserActivity[] }
    >();
    for (const [userId, byDate] of latestByUserDate) {
      const activities = Array.from(byDate.values()).sort(
        (a, b) =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          new Date((a as any).createdAt).getTime() -
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          new Date((b as any).createdAt).getTime(),
      );
      const booked = activities.filter(
        (a) => getBookCancelKind(a.status) === "booked",
      ).length;
      map.set(userId, {
        booked,
        cancelled: activities.length - booked,
        activities,
      });
    }
    return map;
  }, [userActivities]);

  // Baseline midnight for "past date" comparisons
  const todayMidnight = useMemo(() => toMidnight(new Date()), []);
  const rangeKey = useMemo(
    () => `${getDateFormat(startDate)}:${getDateFormat(endDate)}`,
    [startDate, endDate],
  );

  // ── Data fetching ─────────────────────────────────────────────────────────

  const fetchCalendarData = async () => {
    const showInitialLoader = !hasLoadedOnceRef.current;

    if (showInitialLoader) {
      setLoading(true);
    } else {
      setIsRefreshing(true);
    }

    const start = format(startDate, "yyyy-MM-dd");
    const end = format(endDate, "yyyy-MM-dd");
    try {
      const [bookingsRes, activitiesRes] = await Promise.all([
        fetch(`/api/seatbookings?fromDate=${start}&toDate=${end}`),
        fetch(`/api/useractivity?fromDate=${start}&toDate=${end}`),
      ]);

      if (!bookingsRes.ok) throw new Error("Failed to fetch bookings");
      if (!activitiesRes.ok) throw new Error("Failed to fetch user activities");

      const [bookingsData, activitiesData] = await Promise.all([
        bookingsRes.json(),
        activitiesRes.json(),
      ]);

      setBookings(bookingsData?.data ?? []);
      setUserActivities(activitiesData?.data ?? []);
      hasLoadedOnceRef.current = true;
    } catch (error) {
      console.error("Error fetching calendar data:", error);
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  };

  const refreshActivities = async () => {
    const start = format(startDate, "yyyy-MM-dd");
    const end = format(endDate, "yyyy-MM-dd");
    const res = await fetch(
      `/api/useractivity?fromDate=${start}&toDate=${end}`,
    );
    if (res.ok) setUserActivities((await res.json())?.data ?? []);
  };

  useEffect(() => {
    let cancelled = false;
    const start = format(startDate, "yyyy-MM-dd");
    const end = format(endDate, "yyyy-MM-dd");
    (async () => {
      try {
        const res = await fetch(
          `/api/attendance?fromDate=${start}&toDate=${end}`,
        );
        if (!res.ok) throw new Error(`status ${res.status}`);
        const json = await res.json();
        // Upstream may wrap the list in its own envelope (e.g. { data: [...] }).
        let employees: unknown = json?.data;
        if (employees && !Array.isArray(employees)) {
          const inner = employees as Record<string, unknown>;
          employees =
            inner.data ?? inner.Data ?? inner.result ?? inner.employees;
        }
        if (!Array.isArray(employees)) {
          console.error("Unexpected attendance payload:", json);
          throw new Error("Unexpected attendance response format");
        }
        const flat: AttendanceDay[] = [];
        for (const emp of employees) {
          for (const day of emp.days ?? []) {
            flat.push({ ...day, refNo: String(emp.refNo) });
          }
        }
        if (!cancelled) setAttendance(flat);
      } catch (error) {
        console.error("Error fetching attendance:", error);
        if (!cancelled) {
          setAttendance([]);
          toast({
            title: "Attendance unavailable",
            description:
              error instanceof Error ? error.message : "Could not load attendance",
            variant: "destructive",
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate]);

  useEffect(() => {
    fetchCalendarData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate, refreshKey]);

  // Scroll today's column into the centre once per visible date range.
  useEffect(() => {
    if (
      !loading &&
      todayRef.current &&
      scrollContainerRef.current &&
      autoScrolledRangeRef.current !== rangeKey
    ) {
      const { clientWidth } = scrollContainerRef.current;
      const { offsetLeft, offsetWidth } = todayRef.current;
      scrollContainerRef.current.scrollLeft =
        offsetLeft - clientWidth / 2 + offsetWidth / 2;
      autoScrolledRangeRef.current = rangeKey;
    }
  }, [loading, rangeKey]);

  // ── Event handlers ────────────────────────────────────────────────────────

  const updateUserActivityStatus = async (
    user: IUser,
    date: Date,
    status: string,
    description: string,
  ) => {
    if (isUserView && user.id !== session?.user?.id) {
      toast({
        title: "Access Denied",
        description: "You can only manage your own status.",
        variant: "destructive",
      });
      return;
    }

    const response = await fetch("/api/useractivity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: user.id,
        date: getDateFormat(date),
        status,
        userName: user.name,
        description,
      }),
    });

    if (!response.ok) {
      const errorBody = await response.json().catch(() => null);
      toast({
        title: "Error",
        description: errorBody?.error || "Failed to update status",
        variant: "destructive",
      });
      return;
    }

    await refreshActivities();
    toast({ title: "Status Updated", description: "Status updated" });
  };

  const handleMarkAsHoliday = async (date: Date) => {
    const dateKey = getDateFormat(date);
    const dateBookings = bookings.filter((b) =>
      isSameDay(new Date(b.startDate), date),
    );

    if (dateBookings.length === 0) {
      toast({
        title: "No Bookings",
        description: `No bookings found for ${formatDayMonth(date)}.`,
      });
      return;
    }

    setMarkingHoliday(dateKey);
    try {
      const results = await Promise.allSettled(
        dateBookings.map((b) =>
          fetch(`/api/seatbookings/${b._id}`, { method: "DELETE" }),
        ),
      );
      const succeeded = results.filter((r) => r.status === "fulfilled").length;
      toast({
        title: "Holiday Marked",
        description: `${succeeded} booking(s) cancelled for ${formatDayMonth(date)}.`,
      });
      await fetchCalendarData();
    } catch {
      toast({
        title: "Error",
        description: "Failed to cancel bookings.",
        variant: "destructive",
      });
    } finally {
      setMarkingHoliday(null);
    }
  };

  const handleDeleteAllForUser = async (user: IUser) => {
    const userBookings = bookings.filter((b) => b.userId === user.id);

    if (userBookings.length === 0) {
      toast({
        title: "No Bookings",
        description: `No bookings found for ${user.name} in this month.`,
      });
      return;
    }

    setDeletingUserId(user.id);
    try {
      const results = await Promise.allSettled(
        userBookings.map((b) =>
          fetch(`/api/seatbookings/${b._id}`, { method: "DELETE" }),
        ),
      );
      const succeeded = results.filter((r) => r.status === "fulfilled").length;
      toast({
        title: "Bookings Cancelled",
        description: `${succeeded} booking(s) cancelled for ${user.name} this month.`,
      });
      await fetchCalendarData();
    } catch {
      toast({
        title: "Error",
        description: "Failed to cancel bookings.",
        variant: "destructive",
      });
    } finally {
      setDeletingUserId(null);
    }
  };

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="relative">
      {isRefreshing && (
        <div className="absolute right-3 top-3 z-40 rounded-md bg-white/90 px-2 py-1 shadow-sm border text-xs text-gray-600 flex items-center gap-2">
          <Loader className="h-3.5 w-3.5 animate-spin" />
          Updating...
        </div>
      )}
      <Card className={cn("p-0 transition-all duration-200")}>
        <div
          className="overflow-x-auto max-h-screen overflow-y-auto"
          ref={scrollContainerRef}
        >
          <div className="inline-block min-w-full align-middle">
            <table className="min-w-full border-collapse">
              <thead className="sticky top-0 z-30 bg-white shadow-md">
                <tr className="bg-gradient-to-r from-primary/10 via-primary/5 to-primary/10">
                  {/* Name column header */}
                  <th className="sticky left-0 z-20 bg-white border-r-2 border-primary/20 px-2 sm:px-4 py-2 text-left min-w-[120px] sm:min-w-[180px]">
                    <div className="flex items-center gap-1 sm:gap-2">
                      <span className="text-xs sm:text-sm font-semibold text-primary truncate">
                        Team Members
                      </span>
                      <Badge
                        variant="secondary"
                        className="text-xs hidden sm:inline-flex"
                      >
                        {users.length}
                      </Badge>
                    </div>
                  </th>

                  {/* Date column headers */}
                  {days.map((date) => {
                    const dateKey = getDateFormat(date);
                    return (
                      <DateHeaderCell
                        key={dateKey}
                        date={date}
                        isHovered={hoveredDate === dateKey}
                        isMarkingHoliday={markingHoliday === dateKey}
                        isUserView={isUserView}
                        isAdmin={isAdmin}
                        todayRef={todayRef}
                        onHoverEnter={() => setHoveredDate(dateKey)}
                        onHoverLeave={() => setHoveredDate(null)}
                        onMarkHoliday={() => handleMarkAsHoliday(date)}
                      />
                    );
                  })}

                  {/* Book/Cancel column header */}
                  <th className="sm:sticky right-16 sm:right-21 z-20 bg-white border-l-2 border-primary/20 px-1 sm:px-2 py-2 sm:py-3 text-center w-13 sm:w-16">
                    {/* <span className="text-[10px] sm:text-xs font-semibold text-primary">
                      Book/Cancel
                    </span> */}
                  </th>

                  {/* Total column header */}
                  <th className="sm:sticky right-0 z-20 bg-white border-l-2 border-primary/20 px-2 sm:px-4 py-2 sm:py-3 text-center w-16 sm:w-21">
                    <div className="flex flex-col gap-0.5 sm:gap-1">
                      <span className="text-xs sm:text-sm font-semibold text-primary">
                        Total
                      </span>
                      <span className="text-xs text-gray-600">Bookings</span>
                    </div>
                  </th>
                </tr>
              </thead>

              <tbody>
                {users.length === 0 && (
                  <tr className="animate-pulse">
                    <td colSpan={days.length + 2} className="px-4 py-3">
                      <div className="flex items-center justify-center">
                        <Loader className="h-5 w-5 text-primary animate-spin" />
                      </div>
                    </td>
                  </tr>
                )}

                {users.map((user, userIndex) => (
                  <tr
                    key={user.id}
                    className={cn(
                      "hover:bg-green-100 transition-colors",
                      loading && "animate-pulse",
                      userIndex % 2 === 0 ? "bg-white" : "bg-gray-100",
                    )}
                  >
                    {/* User name cell */}
                    <td className="sticky left-0 z-10 bg-inherit border-r-2 border-primary/20 px-2 sm:px-3 py-1 sm:py-2">
                      <UserIdentityCell user={user} />
                    </td>

                    {/* Booking cells */}
                    {days.map((date) => {
                      const dateKey = getDateFormat(date);
                      const booking = bookingLookup.get(
                        `${user.id}|${dateKey}`,
                      );
                      const isBooked = !!booking;
                      const isMoreShow =
                        booking?.status.includes("MORE_SHOW") ?? false;
                      const weekend = isWeekend(date);
                      const isTodayDate = isToday(date);
                      const activities =
                        activityLookup.get(`${user.id}|${dateKey}`) ?? [];
                      const isWaiting =
                        activities[0] !== undefined &&
                        /^WAITING\(\d+\)_USER$/.test(activities[0].status);
                      const isPastDate = toMidnight(date) < todayMidnight;
                      const isHoliday =
                        !isBooked &&
                        !weekend &&
                        (dayTotalMap.get(dateKey) ?? 0) === 0;
                      const isStatusDisabled =
                        isPastDate ||
                        (isUserView ? user.id !== session?.user?.id : false);

                      return (
                        <td
                          key={`${user.id}-${dateKey}`}
                          className={cn(
                            "border-l border-gray-200 px-1 py-0.5 cursor-pointer transition-all",
                            weekend && "bg-yellow-50",
                            isTodayDate && "bg-green-100",
                            loading && "pointer-events-none opacity-75",
                            isHoliday && "bg-orange-200",
                          )}
                          onDoubleClick={() => {
                            if (isPastDate || loading) {
                              toast({
                                title: "Action Not Allowed",
                                description:
                                  "You cannot change status for past dates.",
                                variant: "destructive",
                              });
                              return;
                            }
                            if (isUserView && weekend) {
                              toast({
                                title: "Action Not Allowed",
                                description: "You cannot book on weekends.",
                                variant: "destructive",
                              });
                              return;
                            }
                            onCellClick(user.id, dateKey);
                          }}
                        >
                          <AttendanceBadge
                            day={
                              user.refNo
                                ? attendanceLookup.get(
                                    `${user.refNo}|${dateKey}`,
                                  )
                                : undefined
                            }
                          />
                          <BookingCell
                            isBooked={isBooked}
                            weekend={weekend}
                            loading={loading}
                            user={user}
                            date={date}
                            isWaiting={isWaiting}
                            isMoreShow={isMoreShow}
                            onStatusChange={updateUserActivityStatus}
                            userActivities={activities}
                            isTodayDate={isTodayDate}
                            isHoliday={isHoliday}
                            isStatusDisabled={isStatusDisabled}
                            isAdminUser={isAdmin}
                          />
                        </td>
                      );
                    })}

                    {/* Book/Cancel this month */}
                    <td className="sm:sticky right-16 sm:right-21 z-10 bg-inherit border-l-2 border-primary/20 px-1 py-0.5 text-center w-13 sm:w-16">
                      <UserBookCancelCell
                        user={user}
                        entry={userBookCancelMap.get(user.id)}
                      />
                    </td>

                    {/* Row total */}
                    <td
                      onMouseEnter={() => setHoveredUserId(user.id)}
                      onMouseLeave={() => setHoveredUserId(null)}
                      className="sm:sticky right-0 z-10 bg-inherit border-l-2 border-primary/20 px-2 py-0.5 w-16 sm:w-21"
                    >
                      <div className="flex items-center justify-center gap-1">
                        <Badge
                          variant="default"
                          className="text-sm font-bold bg-primary"
                        >
                          {userTotalMap.get(user.id) ?? 0}
                        </Badge>
                        {isAdmin &&
                          !isUserView &&
                          (hoveredUserId === user.id ||
                            deletingUserId === user.id ||
                            deleteConfirmUserId === user.id) && (
                            <ConfirmPopover
                              open={deleteConfirmUserId === user.id}
                              onOpenChange={(open) =>
                                setDeleteConfirmUserId(open ? user.id : null)
                              }
                              title={`Cancel all bookings for ${user.name}?`}
                              description={
                                <>
                                  This will permanently cancel every booking for{" "}
                                  <strong>{user.name}</strong> in the currently
                                  displayed month. This action cannot be undone.
                                </>
                              }
                              confirmLabel="Delete All"
                              onConfirm={() => handleDeleteAllForUser(user)}
                              trigger={
                                <button
                                  disabled={deletingUserId === user.id}
                                  title={`Cancel all bookings for ${user.name} this month`}
                                  className={cn(
                                    "flex items-center justify-center h-5 w-5 rounded-md transition-colors",
                                    deletingUserId === user.id
                                      ? "bg-red-300 text-white cursor-wait"
                                      : "bg-red-500 hover:bg-red-600 text-white cursor-pointer",
                                  )}
                                >
                                  {deletingUserId === user.id ? (
                                    <Loader className="w-2.5 h-2.5 animate-spin" />
                                  ) : (
                                    <Trash2 className="w-2.5 h-2.5" />
                                  )}
                                </button>
                              }
                            />
                          )}
                      </div>
                    </td>
                  </tr>
                ))}

                {/* Daily totals footer row */}
                <tr className="bg-gradient-to-r from-primary/10 via-primary/5 to-primary/10 border-t-2 border-primary/20 sticky bottom-0 z-10">
                  <td className="sticky left-0 bg-gray-100 px-2 sm:px-4 py-2 sm:py-3 font-semibold text-primary text-xs sm:text-sm">
                    Daily Total
                  </td>
                  {days.map((date) => {
                    const dateKey = getDateFormat(date);
                    const weekend = isWeekend(date);
                    const isTodayDate = isToday(date);
                    const dayTotal = dayTotalMap.get(dateKey) ?? 0;

                    return (
                      <td
                        key={`total-${dateKey}`}
                        className={cn(
                          "border-l border-gray-200 px-2 sm:px-4 py-2 sm:py-3 text-center",
                          weekend && "bg-yellow-50",
                          isTodayDate && "bg-green-100",
                        )}
                      >
                        <Badge
                          variant={dayTotal > 0 ? "default" : "secondary"}
                          className="text-xs sm:text-sm font-bold"
                        >
                          {dayTotal}/{stats.totalSeats}
                        </Badge>
                      </td>
                    );
                  })}
                  <td className="sm:sticky right-16 sm:right-21 z-10 bg-gray-100 border-l-2 border-primary/20 px-1 sm:px-2 py-2 sm:py-3 text-center w-13 sm:w-16" />
                  <td className="sm:sticky right-0 z-10 bg-gray-100 border-l-2 border-primary/20 px-2 sm:px-4 py-2 sm:py-3 text-center w-16 sm:w-21">
                    <Badge
                      variant="default"
                      className="text-xs sm:text-sm font-bold bg-primary"
                    >
                      {bookings.length}
                    </Badge>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </Card>
    </div>
  );
}

// ─── DateHeaderCell ───────────────────────────────────────────────────────────

type AttendanceDay = {
  refNo: string;
  date: string;
  day: string;
  firstHalf: string;
  secondHalf: string;
  status: string;
  source: string;
};

function attendanceColor(code: string) {
  if (code === "PR") return "bg-green-100 text-green-700";
  if (code === "AB") return "bg-red-100 text-red-700";
  if (code === "WO") return "bg-gray-100 text-gray-500";
  if (code === "WFH") return "bg-blue-100 text-blue-700";
  return "bg-amber-100 text-amber-700"; // CL and other leave types
}

function AttendanceBadge({ day }: { day?: AttendanceDay }) {
  if (!day) return null;
  const same = day.firstHalf === day.secondHalf;
  const label = same ? day.firstHalf : `${day.firstHalf}/${day.secondHalf}`;
  return (
    <div className="flex justify-center mb-0.5">
      <span
        title={`Attendance: ${day.status} (${day.source})`}
        className={cn(
          "px-1 rounded text-[9px] leading-3 font-semibold",
          attendanceColor(day.firstHalf),
          !same && "ring-1 ring-amber-400",
        )}
      >
        {label}
      </span>
    </div>
  );
}

function DateHeaderCell({
  date,
  isHovered,
  isMarkingHoliday,
  isUserView,
  isAdmin,
  todayRef,
  onHoverEnter,
  onHoverLeave,
  onMarkHoliday,
}: {
  date: Date;
  isHovered: boolean;
  isMarkingHoliday: boolean;
  isUserView: boolean;
  isAdmin: boolean;
  todayRef: React.RefObject<HTMLTableCellElement | null>;
  onHoverEnter: () => void;
  onHoverLeave: () => void;
  onMarkHoliday: () => void;
}) {
  const isTodayDate = isToday(date);
  const weekend = isWeekend(date);
  const [confirmOpen, setConfirmOpen] = useState(false);

  return (
    <th
      ref={isTodayDate ? todayRef : null}
      onMouseEnter={onHoverEnter}
      onMouseLeave={onHoverLeave}
      className={cn(
        "p-1 sm:p-2 text-center border-l border-gray-200 min-w-[50px] sm:min-w-[80px] transition-colors",
        weekend && "bg-yellow-50",
        isTodayDate && "bg-green-100 relative",
      )}
    >
      <div className="flex flex-col gap-0.5 sm:gap-1 justify-center items-center">
        <span
          className={cn(
            "text-xs sm:text-sm font-bold",
            weekend ? "text-yellow-400" : "text-primary",
            isTodayDate && "font-bold text-primary",
          )}
        >
          {formatWeekday(date)}
        </span>
        <span
          className={cn(
            "text-[10px] sm:text-xs font-medium",
            weekend ? "text-yellow-400" : "text-gray-600",
            isTodayDate && "font-bold text-primary",
          )}
        >
          {formatDayMonth(date)}
        </span>
        {isTodayDate && (
          <Badge variant="default" className="justify-center px-1 w-max">
            Today
          </Badge>
        )}
        {isAdmin &&
          !isUserView &&
          (isHovered || isMarkingHoliday || confirmOpen) && (
            <ConfirmPopover
              open={confirmOpen}
              onOpenChange={setConfirmOpen}
              title={`Cancel all bookings for ${formatDayMonth(date)}?`}
              description="This will permanently cancel every booking for this date. This action cannot be undone."
              confirmLabel="Mark Holiday"
              onConfirm={onMarkHoliday}
              trigger={
                <button
                  disabled={isMarkingHoliday}
                  title="Cancel all bookings for this date"
                  className={cn(
                    "flex items-center gap-0.5 text-[9px] sm:text-[10px] font-semibold px-1 py-0.5 rounded-md transition-colors",
                    isMarkingHoliday
                      ? "bg-red-300 text-white cursor-wait"
                      : "bg-red-500 hover:bg-red-600 text-white cursor-pointer",
                  )}
                >
                  <CalendarOff className="w-2.5 h-2.5" />
                  {isMarkingHoliday ? "..." : "Holiday"}
                </button>
              }
            />
          )}
      </div>
    </th>
  );
}

// ─── UserBookCancelCell ───────────────────────────────────────────────────────

function UserBookCancelCell({
  user,
  entry,
}: {
  user: IUser;
  entry?: { booked: number; cancelled: number; activities: IUserActivity[] };
}) {
  const booked = entry?.booked ?? 0;
  const cancelled = entry?.cancelled ?? 0;
  const activities = entry?.activities ?? [];

  return (
    <HoverCard openDelay={10} closeDelay={100}>
      <HoverCardTrigger asChild>
        <Badge variant="outline" className="text-xs font-semibold cursor-default">
          {booked}/{cancelled}
        </Badge>
      </HoverCardTrigger>
      <HoverCardContent className="flex w-64 flex-col gap-0.5 bg-white rounded-2xl p-4 shadow-lg border border-gray-200 z-50 max-h-80 overflow-y-auto">
        <H5>{formatUserName(user.name, user.refNo)}&apos;s Activity This Month</H5>
        {activities.length === 0 ? (
          <p className="text-xs text-gray-500">
            No booking/cancel activity yet.
          </p>
        ) : (
          activities.map((activity) => {
            const kind = getBookCancelKind(activity.status);
            const actor = getBookCancelActor(activity.status);
            const label =
              actor === "Auto"
                ? "Auto Booked"
                : `${actor} ${kind === "booked" ? "Booked" : "Cancelled"}`;

            return (
              <div
                key={String(activity._id)}
                className="mb-1 bg-gradient-to-b from-gray-100 to-grey-50 p-2 rounded-lg border border-gray-200"
              >
                <p
                  className={cn(
                    "text-xs font-medium",
                    kind === "booked" ? "text-green-700" : "text-red-700",
                  )}
                >
                  {label} · {activity.date}
                </p>
                <p className="text-xs text-gray-500">
                  {displayDateTime(
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    new Date((activity as any).createdAt) ?? null,
                  )}
                </p>
              </div>
            );
          })
        )}
      </HoverCardContent>
    </HoverCard>
  );
}

// ─── UserIdentityCell ─────────────────────────────────────────────────────────

function UserIdentityCell({ user }: { user: IUser }) {
  const initials = user.name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);

  return (
    <div className="flex items-center gap-2 sm:gap-3">
      <Avatar className="h-6 w-6 sm:h-8 sm:w-8 border-2 border-primary/20">
        <AvatarImage src={user.avator} alt={user.name} />
        <AvatarFallback className="bg-primary/10 text-primary text-[10px] sm:text-xs font-semibold">
          {initials}
        </AvatarFallback>
      </Avatar>
      <div className="flex flex-col min-w-0">
        <span className="text-xs sm:text-sm font-medium text-gray-900 truncate w-[100px] sm:w-auto">
          {formatUserName(user.name, user.refNo)}
        </span>
        <span className="text-[10px] sm:text-xs text-gray-500 truncate hidden sm:inline w-[100px] sm:w-auto">
          {user.email}
        </span>
      </div>
    </div>
  );
}

// ─── BookingCell ──────────────────────────────────────────────────────────────

interface BookingCellProps {
  isBooked: boolean;
  weekend: boolean;
  loading: boolean;
  user: IUser;
  date: Date;
  onStatusChange: (
    user: IUser,
    date: Date,
    status: string,
    description: string,
  ) => void;
  userActivities: IUserActivity[];
  isStatusDisabled: boolean;
  isTodayDate: boolean;
  isWaiting: boolean;
  isMoreShow: boolean;
  isHoliday: boolean;
  isAdminUser: boolean;
}

const STATUS_MENU_ITEMS: Array<{
  label: string;
  base: string;
  description: string;
  todayOnly?: boolean;
}> = [
    { label: "Status: Leave", base: "LEAVE", description: "Marked leave" },
    {
      label: "Status: FH Leave",
      base: "FH_LEAVE",
      description: "Marked FH Leave",
    },
    {
      label: "Status: SH Leave",
      base: "SH_LEAVE",
      description: "Marked SH Leave",
    },
    { label: "Status: WFO", base: "WFO", description: "Marked WFO" },
    { label: "Status: WFH", base: "WFH", description: "Marked WFH" },
    {
      label: "Status: NO-SHOW",
      base: "NO-SHOW",
      description: "Marked NO-SHOW",
      todayOnly: true,
    },
  ];

function BookingCell({
  isBooked,
  weekend,
  loading,
  user,
  date,
  onStatusChange,
  userActivities,
  isStatusDisabled,
  isTodayDate,
  isWaiting,
  isMoreShow,
  isHoliday,
  isAdminUser,
}: BookingCellProps) {
  // Sort activities once; most-recent first
  const sortedActivities = useMemo(
    () => [...userActivities].sort((a, b) => (a._id < b._id ? 1 : -1)),
    [userActivities],
  );
  const latestActivity = sortedActivities[0];

  const StatusCell = ({
    className,
    children,
  }: {
    className?: string;
    children?: React.ReactNode;
  }) => (
    <div
      className={cn(
        "h-6 sm:h-7 rounded-lg flex items-center justify-center transition-all duration-200",
        !isBooked &&
        !weekend &&
        "bg-gray-200 hover:bg-gray-300 hover:scale-105",
        weekend && "bg-gray-300 opacity-50",
        weekend && isStatusDisabled && "cursor-not-allowed",
        className,
        isBooked &&
        "bg-gradient-to-br from-green-300 to-green-400 shadow-md hover:shadow-lg hover:scale-105",
        isMoreShow &&
        "animate-bounce bg-gradient-to-br from-indigo-300 to-indigo-400",
        isWaiting &&
        "animate-pulse bg-gradient-to-br from-yellow-300 to-yellow-400",
        loading && "cursor-wait",
        isHoliday && !isBooked && !weekend && "bg-orange-300",
      )}
    >
      {isHoliday ? (
        <span className="text-white text-[10px] sm:text-xs font-semibold">
          Holiday
        </span>
      ) : isBooked ? (
        <span className="text-white text-[10px] sm:text-xs font-semibold">
          {weekend ? "Support" : isMoreShow ? "More Show" : "Booked"}
        </span>
      ) : weekend ? (
        <span className="text-[10px] sm:text-xs text-gray-500 font-medium px-1">
          WO
        </span>
      ) : (
        <span className="text-[10px] sm:text-xs text-gray-500 font-medium">
          {children}
        </span>
      )}
    </div>
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger disabled={isBooked || weekend || isStatusDisabled}>
        {latestActivity ? (
          <HoverCard openDelay={10} closeDelay={100}>
            <HoverCardTrigger asChild>
              <div className="relative">
                <StatusCell
                  className={cn(
                    latestActivity.status.includes("LEAVE") &&
                    !isBooked &&
                    "animate-pulse bg-red-200 rounded-lg",
                    latestActivity.status.includes("NO-SHOW") &&
                    !isBooked &&
                    "animate-bounce bg-orange-300 rounded-lg",
                  )}
                >
                  {latestActivity.status.split("_")?.[0] ?? "WFH"}
                </StatusCell>
                <span className="absolute -top-1 -right-1 w-3 h-3 bg-blue-500 border-2 border-white rounded-full" />
              </div>
            </HoverCardTrigger>
            <HoverCardContent className="flex w-64 flex-col gap-0.5 bg-white rounded-2xl p-4 shadow-lg border border-gray-200 z-50">
              <H5>Activity Log</H5>
              {userActivities.map((activity) => (
                <div
                  key={String(activity._id)}
                  className="mb-1 bg-gradient-to-b from-gray-100 to-grey-50 p-2 rounded-lg border border-gray-200"
                >
                  <p className="text-xs text-gray-700">
                    {activity.status.replace(/_/g, " ")}
                  </p>
                  <p className="text-xs text-gray-500">
                    {displayDateTime(
                      // eslint-disable-next-line @typescript-eslint/no-explicit-any
                      new Date((activity as any).createdAt) ?? null,
                    )}
                  </p>
                </div>
              ))}
            </HoverCardContent>
          </HoverCard>
        ) : (
          <StatusCell>WFH</StatusCell>
        )}
      </ContextMenuTrigger>

      <ContextMenuContent>
        {STATUS_MENU_ITEMS.filter((item) => !item.todayOnly || isTodayDate).map(
          (item) => (
            <ContextMenuItem
              key={item.base}
              onClick={() =>
                onStatusChange(
                  user,
                  date,
                  buildStatusKey(item.base, isAdminUser),
                  item.description,
                )
              }
            >
              {item.label}
            </ContextMenuItem>
          ),
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
