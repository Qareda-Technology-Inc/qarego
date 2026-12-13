"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { downloadFromApi } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";

export type ExportKind = "trips" | "orders" | "intercity" | "payments" | "payouts" | "refunds";

export const EXPORTS: { kind: ExportKind; label: string; detail: string }[] = [
  {
    kind: "trips",
    label: "Rides and parcels",
    detail: "Every trip: customer, rider, fare, payment, QareGO commission and rider pay.",
  },
  {
    kind: "orders",
    label: "Store orders",
    detail: "Food, groceries, pharmacy, gas and laundry: totals, fees and who gets what.",
  },
  {
    kind: "intercity",
    label: "Out-of-town trips",
    detail: "Bookings, drivers, fares, cancellation fees and refunds.",
  },
  {
    kind: "payments",
    label: "Payments received",
    detail: "Mobile money and card payments, with the Paystack reference.",
  },
  {
    kind: "payouts",
    label: "Payouts",
    detail: "Rider cash-outs, store payouts and rider delivery pay.",
  },
  {
    kind: "refunds",
    label: "Refunds",
    detail: "Refunds to customers, done and still open.",
  },
];

/** One download button. The server returns every row for the range (both days included). */
export function ExportButton({
  kind,
  from,
  to,
  label = "Download CSV",
  className = "",
}: {
  kind: ExportKind;
  from: string;
  to: string;
  label?: string;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      await downloadFromApi(`/admin/exports/${kind}?from=${from}&to=${to}`, `qarego-${kind}-${from}-to-${to}.csv`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={download}
        disabled={busy}
        className={`inline-flex items-center rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60 ${className}`}
      >
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
        {busy ? "Preparing…" : label}
      </button>
      {error ? <span className="text-xs text-red-600">{error}</span> : null}
    </span>
  );
}

/** Reports → "Download data": every export for the chosen dates. */
export function DataExports({ from, to }: { from: string; to: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Download data</CardTitle>
        <p className="mt-1 text-sm text-gray-500">
          Spreadsheets (CSV) with every row for the dates above, for accounting and checking against Paystack. They
          hold customers&apos; and riders&apos; names and phone numbers: keep them safe. Each download is recorded in
          the activity log.
        </p>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-gray-100">
          {EXPORTS.map((e) => (
            <li key={e.kind} className="flex flex-wrap items-center gap-3 py-3">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-gray-900">{e.label}</span>
                <span className="block text-xs text-gray-500">{e.detail}</span>
              </span>
              <ExportButton kind={e.kind} from={from} to={to} />
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
