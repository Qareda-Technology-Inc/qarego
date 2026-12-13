"use client";

import { useEffect, useState } from "react";
import { CalendarClock, X } from "lucide-react";
import { fetcher } from "@/lib/api";

type Notice = {
  restaurantId: string;
  name: string;
  until: string;
  ended: boolean;
  daysLeft: number;
  commissionRate: number;
  priceWord: string;
};

const DISMISSED_KEY = "freePeriodNoticesDismissed";
const keyOf = (n: Notice) => `${n.restaurantId}:${n.until}:${n.ended ? "ended" : "ending"}`;
const percent = (rate: number) => `${Math.round(rate * 1000) / 10}%`;
const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

function readDismissed(): string[] {
  try {
    return JSON.parse(localStorage.getItem(DISMISSED_KEY) || "[]");
  } catch {
    return [];
  }
}

/**
 * Owner-only notice when a store's commission-free period ends soon (or just ended). The same
 * dates as the SMS reminder (server/utils/freePeriodReminders.js). Can be closed.
 */
export function FreePeriodNotice() {
  const [notices, setNotices] = useState<Notice[]>([]);

  useEffect(() => {
    let alive = true;
    fetcher("/merchant/free-period-notices")
      .then((d: { notices?: Notice[] }) => {
        if (!alive) return;
        const dismissed = new Set(readDismissed());
        setNotices((d.notices ?? []).filter((n) => !dismissed.has(keyOf(n))));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const dismiss = (n: Notice) => {
    const next = [...readDismissed(), keyOf(n)].slice(-50);
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
    setNotices((list) => list.filter((x) => keyOf(x) !== keyOf(n)));
  };

  if (!notices.length) return null;
  return (
    <div className="space-y-2">
      {notices.map((n) => (
        <div
          key={keyOf(n)}
          className={`flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm ${
            n.ended ? "border-slate-200 bg-slate-50 text-slate-800" : "border-amber-200 bg-amber-50 text-amber-900"
          }`}
          role="status"
        >
          <CalendarClock className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <p className="flex-1">
            {n.ended ? (
              <>
                <strong>The free period for {n.name} has ended</strong> ({day(n.until)}). QareGO&apos;s{" "}
                {percent(n.commissionRate)} commission now applies to the {n.priceWord} price of new orders.
              </>
            ) : (
              <>
                <strong>
                  The free period for {n.name} ends {n.daysLeft === 1 ? "tomorrow" : `in ${n.daysLeft} days`}
                </strong>{" "}
                ({day(n.until)}). After that, QareGO&apos;s {percent(n.commissionRate)} commission applies to the{" "}
                {n.priceWord} price of each new order. Orders placed before then stay free.
              </>
            )}
          </p>
          <button
            type="button"
            onClick={() => dismiss(n)}
            className="rounded-lg p-1 opacity-60 hover:bg-black/5 hover:opacity-100"
            aria-label="Close this notice"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
