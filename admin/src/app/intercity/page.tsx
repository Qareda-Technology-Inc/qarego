"use client";

// Out-of-town car trips: who booked, when, which driver, and refunds. Cancel one with a full refund.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, RefreshCw, Route } from "lucide-react";
import { fetcher } from "@/lib/api";
import { notify } from "@/lib/notify";
import { CURRENCY_SYMBOL } from "@/lib/currency";
import { Card, CardContent } from "@/components/ui/Card";

type Person = { _id: string; name?: string; phone?: string; driverDetails?: { vehicle?: { make?: string; model?: string; plateNumber?: string } } } | null;
type Place = { address: string };
type Trip = {
  _id: string;
  customer: Person;
  rider: Person;
  pickup: Place;
  drop: Place;
  distance: number;
  fare: number;
  scheduledFor: string | null;
  passengers: number;
  note?: string | null;
  status: "AWAITING_PAYMENT" | "OPEN" | "ACCEPTED" | "ON_TRIP" | "COMPLETED" | "CANCELLED" | "EXPIRED";
  paymentStatus: string;
  ride?: string | null;
  cancelledBy?: string | null;
  cancelReason?: string | null;
  cancelFee?: number;
  refund?: { status?: string | null; amount?: number; error?: string | null };
  createdAt: string;
};
type Filter = "upcoming" | "needs_driver" | "COMPLETED" | "CANCELLED" | "refunds" | "";

const STATUS: Record<Trip["status"], { label: string; cls: string }> = {
  AWAITING_PAYMENT: { label: "Not paid yet", cls: "bg-amber-100 text-amber-800" },
  OPEN: { label: "Needs a driver", cls: "bg-red-100 text-red-800" },
  ACCEPTED: { label: "Driver confirmed", cls: "bg-green-100 text-green-800" },
  ON_TRIP: { label: "On the trip", cls: "bg-blue-100 text-blue-800" },
  COMPLETED: { label: "Completed", cls: "bg-gray-100 text-gray-700" },
  CANCELLED: { label: "Cancelled", cls: "bg-gray-100 text-gray-700" },
  EXPIRED: { label: "Not paid", cls: "bg-gray-100 text-gray-500" },
};

const money = (n?: number) => `${CURRENCY_SYMBOL}${(Number(n) || 0).toFixed(2)}`;
const short = (p?: Place) => String(p?.address || "").split(",")[0].trim() || "—";
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "Now";
const person = (p: Person) => (p ? `${p.name || "—"}${p.phone ? ` · ${p.phone}` : ""}` : "—");

function refundText(t: Trip): string | null {
  if (!t.refund?.status) return null;
  const amount = money(t.refund.amount);
  if (t.refund.status === "processed") return `Refunded ${amount}`;
  if (t.refund.status === "requested") return `Refund of ${amount} in progress`;
  return `Refund of ${amount} failed${t.refund.error ? `: ${t.refund.error}` : ""}. Send it by hand.`;
}

function TripCard({ trip, onChanged }: { trip: Trip; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const live = ["AWAITING_PAYMENT", "OPEN", "ACCEPTED", "ON_TRIP"].includes(trip.status);
  const s = STATUS[trip.status];

  const cancel = async () => {
    const paid = trip.paymentStatus === "PAID";
    const reason = window.prompt(
      `Cancel ${short(trip.pickup)} → ${short(trip.drop)}?${paid ? ` The customer gets the full ${money(trip.fare)} back.` : ""}\n\nReason (the customer sees it):`,
      "Cancelled by QareGO"
    );
    if (reason === null) return;
    setBusy(true);
    try {
      await fetcher(`/admin/intercity/${trip._id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
      notify.success("Trip cancelled");
      onChanged();
    } catch (e) {
      notify.error(e instanceof Error ? e.message : "Couldn't cancel");
    } finally {
      setBusy(false);
    }
  };

  const refund = refundText(trip);
  const car = trip.rider?.driverDetails?.vehicle;

  return (
    <Card>
      <CardContent className="space-y-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold text-gray-900">
              {short(trip.pickup)} → {short(trip.drop)}
            </p>
            <p className="text-sm text-gray-500">
              {when(trip.scheduledFor)} · about {Math.round(trip.distance)} km · {trip.passengers} passenger
              {trip.passengers === 1 ? "" : "s"} · #{trip._id.slice(-8).toUpperCase()}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-gray-900">{money(trip.fare)}</span>
            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${s.cls}`}>{s.label}</span>
          </div>
        </div>
        <div className="grid gap-1 text-sm text-gray-700 sm:grid-cols-2">
          <p>
            <span className="text-gray-500">Customer:</span>{" "}
            {trip.customer ? <Link href={`/customers/${trip.customer._id}`} className="text-blue-600 hover:underline">{person(trip.customer)}</Link> : "—"}
          </p>
          <p>
            <span className="text-gray-500">Driver:</span>{" "}
            {trip.rider ? (
              <Link href={`/drivers/${trip.rider._id}`} className="text-blue-600 hover:underline">
                {person(trip.rider)}
                {car ? ` (${[car.make, car.model, car.plateNumber].filter(Boolean).join(" ")})` : ""}
              </Link>
            ) : (
              "none yet"
            )}
          </p>
          <p className="sm:col-span-2">
            <span className="text-gray-500">From:</span> {trip.pickup.address}
          </p>
          <p className="sm:col-span-2">
            <span className="text-gray-500">To:</span> {trip.drop.address}
          </p>
          {trip.note ? (
            <p className="sm:col-span-2">
              <span className="text-gray-500">Note:</span> {trip.note}
            </p>
          ) : null}
          <p>
            <span className="text-gray-500">Payment:</span> {trip.paymentStatus.toLowerCase().replace("_", " ")}
          </p>
          {trip.ride ? (
            <p>
              <Link href={`/trips/${trip.ride}`} className="text-blue-600 hover:underline">
                Open the live trip
              </Link>
            </p>
          ) : null}
          {trip.status === "CANCELLED" ? (
            <p className="sm:col-span-2">
              <span className="text-gray-500">Cancelled by:</span> {String(trip.cancelledBy || "").toLowerCase()}
              {trip.cancelReason ? ` (${trip.cancelReason})` : ""}
              {trip.cancelFee ? ` · ${money(trip.cancelFee)} paid to the driver` : ""}
            </p>
          ) : null}
          {refund ? (
            <p className={`sm:col-span-2 ${trip.refund?.status === "failed" ? "text-red-700" : ""}`}>{refund}</p>
          ) : null}
        </div>
        {live ? (
          <div className="flex justify-end">
            <button
              onClick={cancel}
              disabled={busy}
              className="rounded-lg border border-red-200 bg-white px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              {busy ? "Cancelling…" : "Cancel and refund"}
            </button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export default function IntercityPage() {
  const [filter, setFilter] = useState<Filter>("upcoming");
  const [trips, setTrips] = useState<Trip[] | null>(null);
  const [counts, setCounts] = useState<{ needsDriver?: number; upcoming?: number; refundIssues?: number }>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetcher(`/admin/intercity?status=${filter}`);
      setTrips(data.trips ?? []);
      setCounts(data.counts ?? {});
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load trips");
    }
  }, [filter]);

  useEffect(() => {
    const first = setTimeout(load, 0);
    return () => clearTimeout(first);
  }, [load]);

  const tabs: { key: Filter; label: string }[] = [
    { key: "upcoming", label: `Upcoming${counts.upcoming ? ` (${counts.upcoming})` : ""}` },
    { key: "needs_driver", label: `Needs a driver${counts.needsDriver ? ` (${counts.needsDriver})` : ""}` },
    { key: "COMPLETED", label: "Completed" },
    { key: "CANCELLED", label: "Cancelled" },
    { key: "refunds", label: `Refunds${counts.refundIssues ? ` (${counts.refundIssues} failed)` : ""}` },
    { key: "", label: "All" },
  ];

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">Out-of-town trips</h1>
          <p className="text-sm text-gray-500">
            Car trips to other towns, paid upfront. Prices and rules are in Settings → Out-of-town.
          </p>
        </div>
        <button
          onClick={load}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          <RefreshCw className="h-4 w-4" />
          Refresh
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button
            key={t.key || "all"}
            onClick={() => {
              setTrips(null);
              setFilter(t.key);
            }}
            className={`rounded-full px-3 py-1.5 text-sm font-medium ${
              filter === t.key ? "bg-gray-900 text-white" : "bg-white text-gray-600 ring-1 ring-gray-200 hover:bg-gray-50"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      {trips === null ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-gray-400" />
        </div>
      ) : trips.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-12 text-gray-400">
          <Route className="h-8 w-8" />
          <p className="text-sm">No trips here.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {trips.map((t) => (
            <TripCard key={t._id} trip={t} onChanged={load} />
          ))}
        </div>
      )}
    </div>
  );
}
