"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, MessageSquareText, Star } from "lucide-react";
import { fetcher } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";

type Reviews = {
  scope: string;
  average: number | null;
  ratings: number;
  withText: number;
  byStars: Record<"1" | "2" | "3" | "4" | "5", number>;
  stores: { _id: string; name: string }[];
  reviews: {
    _id: string;
    order: string;
    orderedAt: string;
    store: string;
    stars: number;
    text: string | null;
    customer: string;
    items: string;
  }[];
  total: number;
  page: number;
  pages: number;
};

function Stars({ value, size = "h-4 w-4" }: { value: number; size?: string }) {
  return (
    <span className="inline-flex" aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={`${size} ${n <= Math.round(value) ? "fill-amber-400 text-amber-400" : "text-slate-300"}`}
          aria-hidden="true"
        />
      ))}
    </span>
  );
}

const orderDay = (value: string) =>
  new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** What customers said about the store after their orders. */
export default function ReviewsPage() {
  const { isOwner, restaurants } = useAuth();
  const [store, setStore] = useState("all");
  const [stars, setStars] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Reviews | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      setLoading(true);
      setError("");
      const params = new URLSearchParams({ page: String(page) });
      if (isOwner) params.set("restaurantId", store);
      if (stars) params.set("stars", String(stars));
      fetcher(`/merchant/reviews?${params}`)
        .then((d: Reviews) => alive && setData(d))
        .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : "Could not load reviews"))
        .finally(() => alive && setLoading(false));
    }, 0);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [isOwner, store, stars, page]);

  const filterStars = (n: number) => {
    setStars((cur) => (cur === n ? null : n));
    setPage(1);
  };
  const multiStore = isOwner && restaurants.length > 1;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto">
          <h1 className="text-2xl font-bold text-foreground">Reviews</h1>
          <p className="mt-1 text-sm text-muted">
            Ratings and comments customers left after their orders. Only their first name is shown.
          </p>
        </div>
        {multiStore ? (
          <select
            value={store}
            onChange={(e) => {
              setStore(e.target.value);
              setPage(1);
            }}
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
      </div>

      {error ? <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{error}</p> : null}

      {!data ? (
        <div className="flex min-h-[40vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-brand" />
        </div>
      ) : (
        <>
          <section className="grid gap-5 rounded-2xl border border-border bg-white p-5 shadow-sm sm:grid-cols-[200px_1fr] sm:p-6">
            <div className="text-center sm:border-r sm:border-border sm:pr-5">
              {data.average != null ? (
                <>
                  <p className="text-5xl font-bold text-foreground">{data.average.toFixed(1)}</p>
                  <Stars value={data.average} size="h-5 w-5" />
                  <p className="mt-1 text-sm text-muted">
                    {data.ratings} rating{data.ratings === 1 ? "" : "s"} · {data.withText} with comments
                  </p>
                </>
              ) : (
                <p className="py-4 text-sm text-muted">No ratings yet. Customers can rate their order once it&apos;s delivered.</p>
              )}
            </div>
            <div className="space-y-1.5">
              {[5, 4, 3, 2, 1].map((n) => {
                const count = data.byStars[String(n) as keyof Reviews["byStars"]] ?? 0;
                const share = data.ratings ? (count / data.ratings) * 100 : 0;
                const active = stars === n;
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() => filterStars(n)}
                    disabled={!count && !active}
                    className={`flex w-full items-center gap-3 rounded-lg px-2 py-1 text-sm transition ${
                      active ? "bg-amber-50 ring-1 ring-amber-300" : "hover:bg-slate-50 disabled:hover:bg-transparent"
                    }`}
                  >
                    <span className="w-12 text-left text-slate-700">{n} star{n === 1 ? "" : "s"}</span>
                    <span className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                      <span className="block h-full rounded-full bg-amber-400" style={{ width: `${share}%` }} />
                    </span>
                    <span className="w-8 text-right text-muted">{count}</span>
                  </button>
                );
              })}
              {stars ? (
                <button type="button" onClick={() => filterStars(stars)} className="px-2 text-xs font-medium text-brand">
                  Show all ratings
                </button>
              ) : null}
            </div>
          </section>

          <section className={`space-y-3 transition-opacity ${loading ? "opacity-50" : ""}`}>
            {data.reviews.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-border bg-white p-8 text-center text-sm text-muted">
                {stars ? `No ${stars}-star ratings.` : "No reviews yet."}
              </p>
            ) : (
              data.reviews.map((r) => (
                <article key={r._id} className="rounded-2xl border border-border bg-white p-4 shadow-sm">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Stars value={r.stars} />
                    <span className="text-sm font-medium text-foreground">{r.customer}</span>
                    <span className="text-xs text-muted">
                      Order #{r.order} · {orderDay(r.orderedAt)}
                      {multiStore && store === "all" ? ` · ${r.store}` : ""}
                    </span>
                  </div>
                  {r.text ? (
                    <p className="mt-2 flex gap-2 text-sm text-slate-800">
                      <MessageSquareText className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                      <span className="whitespace-pre-line">{r.text}</span>
                    </p>
                  ) : (
                    <p className="mt-2 text-xs italic text-muted">Rating only, no comment.</p>
                  )}
                  {r.items ? <p className="mt-2 truncate text-xs text-muted">{r.items}</p> : null}
                </article>
              ))
            )}
          </section>

          {data.pages > 1 ? (
            <div className="flex items-center justify-center gap-3 text-sm">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="inline-flex items-center rounded-xl border border-border bg-white px-3 py-1.5 disabled:opacity-40"
              >
                <ChevronLeft className="mr-1 h-4 w-4" /> Newer
              </button>
              <span className="text-muted">
                Page {data.page} of {data.pages}
              </span>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(data.pages, p + 1))}
                disabled={page >= data.pages}
                className="inline-flex items-center rounded-xl border border-border bg-white px-3 py-1.5 disabled:opacity-40"
              >
                Older <ChevronRight className="ml-1 h-4 w-4" />
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
