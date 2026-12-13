"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Loader2, Printer } from "lucide-react";
import { downloadFromApi, fetcher } from "@/lib/api";
import { formatCurrency } from "@/lib/currency";
import { useAuth } from "@/context/AuthContext";
import { Button } from "@/components/ui/Button";

type Method = "momo" | "courier" | "counter";
type PayoutStatus = "paid" | "on_the_way" | "waiting" | "failed";

type Statement = {
  from: string;
  to: string;
  generatedAt: string;
  scope: string;
  stores: { _id: string; name: string; imageEmoji: string | null; address: string | null }[];
  summary: {
    orders: number;
    cancelled: number;
    open: number;
    sales: number;
    commission: number;
    earnings: number;
    momo: { orders: number; earnings: number; paid: number; onTheWay: number; waiting: number; failed: number };
    courier: { orders: number; earnings: number };
    counter: { orders: number; collected: number; qaregoShare: number; earnings: number };
  };
  balance: { opening: number; charges: number; payments: number; closing: number };
  orders: {
    _id: string;
    id: string;
    createdAt: string;
    store: string;
    items: string;
    method: Method;
    status: PayoutStatus;
    sales: number;
    commission: number;
    earnings: number;
    collected: number | null;
    qaregoShare: number | null;
    commissionFree: boolean;
    declined: boolean;
  }[];
  ledger: {
    _id: string;
    createdAt: string;
    type: string;
    amount: number;
    owedAfter: number;
    note: string | null;
    store: string;
    order: string | null;
  }[];
};

type Preset = "lastMonth" | "thisMonth" | "lastWeek" | "custom";
const PRESETS: { key: Preset; label: string }[] = [
  { key: "lastMonth", label: "Last month" },
  { key: "thisMonth", label: "This month" },
  { key: "lastWeek", label: "Last week" },
  { key: "custom", label: "Custom" },
];

// Ghana is on UTC all year, so UTC dates are local dates.
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

function presetRange(p: Exclude<Preset, "custom">) {
  const today = new Date(`${iso(new Date())}T00:00:00Z`);
  if (p === "thisMonth") return { from: `${iso(today).slice(0, 8)}01`, to: iso(today) };
  if (p === "lastWeek") {
    // Monday to Sunday of the week before this one.
    const monday = addDays(today, -((today.getUTCDay() + 6) % 7));
    return { from: iso(addDays(monday, -7)), to: iso(addDays(monday, -1)) };
  }
  const firstThis = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const lastPrev = addDays(firstThis, -1);
  return { from: `${iso(lastPrev).slice(0, 8)}01`, to: iso(lastPrev) };
}

const longDay = (key: string) =>
  new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortDateTime = (value: string) =>
  new Date(value).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });

const METHOD_LABEL: Record<Method, string> = {
  momo: "MoMo payout",
  courier: "Cash from courier",
  counter: "Cash at counter",
};
const STATUS_LABEL: Record<PayoutStatus, string> = {
  paid: "Paid",
  on_the_way: "On its way",
  waiting: "Not sent yet",
  failed: "Failed, QareGO will resend",
};
const STATUS_TONE: Record<PayoutStatus, string> = {
  paid: "text-emerald-700",
  on_the_way: "text-blue-700",
  waiting: "text-amber-700",
  failed: "text-red-700",
};
const LEDGER_LABEL: Record<string, string> = {
  PICKUP_COMMISSION: "QareGO's share of a pickup order",
  CANCELLATION_FEE: "Cancellation charge",
  MOMO_PAYMENT: "You paid QareGO (MoMo/card)",
  CASH_PAYMENT: "You paid QareGO (cash)",
};

export default function StatementsPage() {
  const router = useRouter();
  const { user, isOwner, restaurants } = useAuth();
  const [preset, setPreset] = useState<Preset>("lastMonth");
  const [range, setRange] = useState(() => presetRange("lastMonth"));
  const [store, setStore] = useState("all");
  const [data, setData] = useState<Statement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (user && !isOwner) router.replace("/orders");
  }, [user, isOwner, router]);

  const query = useMemo(
    () => new URLSearchParams({ from: range.from, to: range.to, restaurantId: store }).toString(),
    [range, store]
  );

  useEffect(() => {
    if (!isOwner) return;
    let alive = true;
    const t = setTimeout(() => {
      setLoading(true);
      setError("");
      fetcher(`/merchant/statement?${query}`)
        .then((d: Statement) => alive && setData(d))
        .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : "Could not load the statement"))
        .finally(() => alive && setLoading(false));
    }, 0);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [isOwner, query]);

  const pickPreset = (p: Preset) => {
    setPreset(p);
    if (p !== "custom") setRange(presetRange(p));
  };

  const downloadCsv = async () => {
    setDownloading(true);
    try {
      await downloadFromApi(`/merchant/statement.csv?${query}`, `qarego-statement-${range.from}-to-${range.to}.csv`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed");
    } finally {
      setDownloading(false);
    }
  };

  if (!isOwner) return null;
  const s = data?.summary;
  const storeTitle =
    data && data.scope !== "all" ? data.stores[0]?.name : restaurants.length > 1 ? "All your stores" : data?.stores[0]?.name;

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="space-y-4 print:hidden">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Statements</h1>
          <p className="mt-1 text-sm text-muted">
            What you earned in a period, how the money reached you, and what you owe QareGO. Print it, save it as a
            PDF or download a spreadsheet for your records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => pickPreset(p.key)}
              className={`rounded-full px-3 py-1.5 text-sm font-medium transition ${
                preset === p.key ? "bg-slate-900 text-white" : "border border-border bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {p.label}
            </button>
          ))}
          {preset === "custom" ? (
            <span className="flex items-center gap-2 text-sm">
              <input
                type="date"
                value={range.from}
                max={range.to}
                onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))}
                className="h-9 rounded-xl border border-border px-2"
              />
              <span className="text-muted">to</span>
              <input
                type="date"
                value={range.to}
                min={range.from}
                max={iso(new Date())}
                onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))}
                className="h-9 rounded-xl border border-border px-2"
              />
            </span>
          ) : null}
          {restaurants.length > 1 ? (
            <select
              value={store}
              onChange={(e) => setStore(e.target.value)}
              className="h-9 rounded-xl border border-border bg-white px-3 text-sm"
            >
              <option value="all">All stores</option>
              {restaurants.map((r) => (
                <option key={r._id} value={r._id}>
                  {r.name}
                </option>
              ))}
            </select>
          ) : null}
          <span className="ml-auto flex gap-2">
            <Button variant="outline" onClick={() => window.print()} disabled={!data || loading}>
              <Printer className="mr-2 h-4 w-4" /> Print or save PDF
            </Button>
            <Button variant="outline" onClick={downloadCsv} disabled={!data || downloading}>
              {downloading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
              Spreadsheet (CSV)
            </Button>
          </span>
        </div>
      </div>

      {error ? <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800 print:hidden">{error}</p> : null}

      {!data || !s ? (
        <div className="flex min-h-[40vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-brand" />
        </div>
      ) : (
        <article
          className={`space-y-6 rounded-2xl border border-border bg-white p-5 shadow-sm transition-opacity sm:p-8 print:rounded-none print:border-0 print:p-0 print:shadow-none ${
            loading ? "opacity-50" : ""
          }`}
        >
          <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">QareGO store statement</p>
              <h2 className="mt-1 text-xl font-bold text-foreground">{storeTitle}</h2>
              {data.scope !== "all" && data.stores[0]?.address ? (
                <p className="text-sm text-muted">{data.stores[0].address}</p>
              ) : null}
            </div>
            <div className="text-right text-sm">
              <p className="font-semibold text-foreground">
                {data.from === data.to ? longDay(data.from) : `${longDay(data.from)} – ${longDay(data.to)}`}
              </p>
              <p className="text-muted">Made on {new Date(data.generatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</p>
            </div>
          </header>

          <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Tile label="Delivered orders" value={String(s.orders)} />
            <Tile label="Sales" value={formatCurrency(s.sales)} hint="Item prices" />
            <Tile label="QareGO commission" value={formatCurrency(s.commission)} />
            <Tile label="Your earnings" value={formatCurrency(s.earnings)} strong />
          </section>

          <section>
            <h3 className="mb-2 text-base font-semibold text-foreground">How you were paid</h3>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-border">
                <PayRow
                  label="MoMo payouts"
                  orders={s.momo.orders}
                  amount={s.momo.earnings}
                  detail={
                    s.momo.orders
                      ? [
                          s.momo.paid ? `${formatCurrency(s.momo.paid)} paid` : null,
                          s.momo.onTheWay ? `${formatCurrency(s.momo.onTheWay)} on its way` : null,
                          s.momo.waiting ? `${formatCurrency(s.momo.waiting)} not sent yet` : null,
                          s.momo.failed ? `${formatCurrency(s.momo.failed)} failed, QareGO will resend` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : "Customers who paid by mobile money or card"
                  }
                />
                <PayRow
                  label="Cash from couriers"
                  orders={s.courier.orders}
                  amount={s.courier.earnings}
                  detail="Paid to you in cash when the courier picked up the order"
                />
                <PayRow
                  label="Cash at the counter"
                  orders={s.counter.orders}
                  amount={s.counter.earnings}
                  detail={
                    s.counter.orders
                      ? `Customers paid you ${formatCurrency(s.counter.collected)} for pickup orders. ${formatCurrency(
                          s.counter.qaregoShare
                        )} of it is QareGO's share and was added to what you owe.`
                      : "Pickup orders paid in cash at your store"
                  }
                />
                <tr className="font-semibold">
                  <td className="py-2.5">Total earnings</td>
                  <td className="whitespace-nowrap py-2.5 pr-3 text-right text-muted">{s.orders} orders</td>
                  <td className="py-2.5 text-right">{formatCurrency(s.earnings)}</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="rounded-xl bg-slate-50 p-4 print:bg-white print:p-0">
            <h3 className="mb-2 text-base font-semibold text-foreground">Your balance with QareGO</h3>
            <dl className="space-y-1.5 text-sm">
              <BalanceRow label={`Owed at the start (${longDay(data.from)})`} value={data.balance.opening} />
              <BalanceRow label="Added in this period (pickup orders, cancellation charges)" value={data.balance.charges} sign="+" />
              <BalanceRow label="You paid QareGO" value={data.balance.payments} sign="−" />
              <div className="flex justify-between border-t border-border pt-1.5 font-semibold">
                <dt>Owed at the end ({longDay(data.to)})</dt>
                <dd>{formatCurrency(data.balance.closing)}</dd>
              </div>
            </dl>
          </section>

          <p className="text-xs text-muted">
            Counts orders placed in this period and delivered.
            {s.open ? ` ${s.open} order${s.open === 1 ? " is" : "s are"} still in progress and not included yet.` : ""}
            {s.cancelled ? ` ${s.cancelled} order${s.cancelled === 1 ? " was" : "s were"} cancelled.` : ""} Your earnings
            are item prices minus QareGO&apos;s commission; delivery and service fees aren&apos;t yours, and orders in
            your free period have no commission.
          </p>

          <section>
            <h3 className="mb-2 text-base font-semibold text-foreground">Orders</h3>
            {data.orders.length === 0 ? (
              <p className="text-sm text-muted">No delivered orders in this period.</p>
            ) : (
              <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full min-w-[640px] text-sm print:min-w-0 print:text-xs">
                  <thead>
                    <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
                      <th className="py-2 pr-3 font-medium">Date</th>
                      <th className="py-2 pr-3 font-medium">Order</th>
                      {data.scope === "all" && data.stores.length > 1 ? <th className="py-2 pr-3 font-medium">Store</th> : null}
                      <th className="py-2 pr-3 font-medium">Paid by</th>
                      <th className="py-2 pr-3 text-right font-medium">Sales</th>
                      <th className="py-2 pr-3 text-right font-medium">Commission</th>
                      <th className="py-2 text-right font-medium">You earn</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.orders.map((o) => (
                      <tr key={o._id} className="break-inside-avoid align-top">
                        <td className="whitespace-nowrap py-2 pr-3 text-muted">{shortDateTime(o.createdAt)}</td>
                        <td className="py-2 pr-3">
                          <span className="font-medium">#{o.id}</span>
                          {o.items ? <span className="block max-w-[240px] truncate text-xs text-muted print:max-w-none print:whitespace-normal">{o.items}</span> : null}
                        </td>
                        {data.scope === "all" && data.stores.length > 1 ? <td className="py-2 pr-3">{o.store}</td> : null}
                        <td className="py-2 pr-3">
                          {METHOD_LABEL[o.method]}
                          {o.method === "momo" ? (
                            <span className={`block text-xs ${STATUS_TONE[o.status]}`}>{STATUS_LABEL[o.status]}</span>
                          ) : null}
                        </td>
                        <td className="py-2 pr-3 text-right">{formatCurrency(o.sales)}</td>
                        <td className="py-2 pr-3 text-right">
                          {o.commissionFree ? <span className="text-xs text-emerald-700">Free period</span> : formatCurrency(o.commission)}
                        </td>
                        <td className="py-2 text-right font-medium">
                          {formatCurrency(o.earnings)}
                          {o.declined ? <span className="block text-xs font-normal text-muted">Count declined</span> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {data.ledger.length ? (
            <section className="break-inside-avoid">
              <h3 className="mb-2 text-base font-semibold text-foreground">Balance changes</h3>
              <table className="w-full text-sm print:text-xs">
                <thead>
                  <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 pr-3 font-medium">What</th>
                    <th className="py-2 pr-3 text-right font-medium">Amount</th>
                    <th className="py-2 text-right font-medium">Owed after</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.ledger.map((e) => (
                    <tr key={e._id}>
                      <td className="whitespace-nowrap py-2 pr-3 text-muted">{shortDateTime(e.createdAt)}</td>
                      <td className="py-2 pr-3">
                        {LEDGER_LABEL[e.type] ?? e.type}
                        {e.order ? ` · order #${e.order}` : ""}
                        {data.scope === "all" && data.stores.length > 1 ? <span className="block text-xs text-muted">{e.store}</span> : null}
                      </td>
                      <td className={`py-2 pr-3 text-right ${e.amount < 0 ? "text-emerald-700" : ""}`}>
                        {e.amount < 0 ? `−${formatCurrency(-e.amount)}` : `+${formatCurrency(e.amount)}`}
                      </td>
                      <td className="py-2 text-right">{formatCurrency(e.owedAfter)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}

          <footer className="border-t border-border pt-4 text-xs text-muted">
            QareGO · Questions about this statement? Contact QareGO support with the order numbers.
          </footer>
        </article>
      )}
    </div>
  );
}

function Tile({ label, value, hint, strong }: { label: string; value: string; hint?: string; strong?: boolean }) {
  return (
    <div className={`rounded-xl border p-3 ${strong ? "border-brand/40 bg-brand/5" : "border-border"}`}>
      <p className="text-xs text-muted">{label}</p>
      <p className={`mt-1 text-lg font-bold ${strong ? "text-foreground" : "text-slate-800"}`}>{value}</p>
      {hint ? <p className="text-[11px] text-muted">{hint}</p> : null}
    </div>
  );
}

function PayRow({ label, orders, amount, detail }: { label: string; orders: number; amount: number; detail: string }) {
  return (
    <tr className="align-top">
      <td className="py-2.5 pr-3">
        <span className="font-medium text-foreground">{label}</span>
        <span className="block text-xs text-muted">{detail}</span>
      </td>
      <td className="whitespace-nowrap py-2.5 pr-3 text-right text-muted">
        {orders} order{orders === 1 ? "" : "s"}
      </td>
      <td className="py-2.5 text-right font-medium">{formatCurrency(amount)}</td>
    </tr>
  );
}

function BalanceRow({ label, value, sign }: { label: string; value: number; sign?: "+" | "−" }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted">{label}</dt>
      <dd>
        {sign && value ? `${sign} ` : ""}
        {formatCurrency(value)}
      </dd>
    </div>
  );
}
