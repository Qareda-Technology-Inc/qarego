// Out-of-town car trips (server: controllers/intercity.js).
import { appAxios } from "./apiInterceptors";
import type { IntercityPolicy } from "@/utils/intercityFare";

type Place = { address: string; latitude: number; longitude: number };

export type IntercityStatus =
  | "AWAITING_PAYMENT"
  | "OPEN"
  | "ACCEPTED"
  | "ON_TRIP"
  | "COMPLETED"
  | "CANCELLED"
  | "EXPIRED";

export type IntercityPerson = {
  _id?: string;
  name?: string;
  phone?: string;
  averageRating?: number;
  totalRatings?: number;
  driverDetails?: { vehicle?: { make?: string; model?: string; color?: string; plateNumber?: string } };
};

export type IntercityTrip = {
  _id: string;
  customer: string | IntercityPerson;
  rider?: IntercityPerson | string | null;
  pickup: Place;
  drop: Place;
  distance: number;
  fare: number;
  scheduledFor: string | null;
  passengers: number;
  note?: string | null;
  status: IntercityStatus;
  paymentStatus: "UNPAID" | "PENDING" | "PAID" | "REFUNDED" | "PARTLY_REFUNDED";
  ride?: string | null;
  cancelledBy?: string | null;
  cancelReason?: string | null;
  cancelFee?: number;
  refund?: { status?: string | null; amount?: number; error?: string | null };
  cancelQuote?: { fee: number; refund: number; free: boolean } | null;
  createdAt: string;
};

export type IntercityPayment = {
  status: "pending" | "success";
  clientReference?: string;
  checkoutUrl?: string | null;
};

/** Fare rates and the out-of-town settings (same call as the ride fare rates). */
export const fetchIntercityPolicy = async (): Promise<IntercityPolicy | null> => {
  const res = await appAxios.get("/ride/fare-rates");
  return res.data?.intercity ?? null;
};

export const createIntercityTrip = async (payload: {
  pickup: Place;
  drop: Place;
  scheduledFor: string | null;
  passengers: number;
  note?: string;
  expectedFare: number;
  clientRequestId?: string;
}): Promise<{ trip: IntercityTrip; payment: IntercityPayment }> => {
  const res = await appAxios.post("/intercity", payload);
  return res.data;
};

export const payIntercityTrip = async (id: string): Promise<IntercityPayment> => {
  const res = await appAxios.post(`/intercity/${id}/pay`);
  return res.data?.payment;
};

export const fetchIntercityTrip = async (id: string): Promise<IntercityTrip> => {
  const res = await appAxios.get(`/intercity/${id}`);
  return res.data?.trip;
};

export const fetchMyIntercityTrips = async (): Promise<IntercityTrip[]> => {
  const res = await appAxios.get("/intercity/mine");
  return res.data?.trips ?? [];
};

export const cancelIntercityTrip = async (
  id: string
): Promise<{ message: string; fee: number; refund: number; trip: IntercityTrip }> => {
  const res = await appAxios.post(`/intercity/${id}/cancel`);
  return res.data;
};

/* Driver */

export type RiderIntercityList = {
  enabled: boolean;
  optedIn: boolean;
  isCarDriver: boolean;
  available: IntercityTrip[];
  mine: IntercityTrip[];
};

export const fetchRiderIntercityTrips = async (): Promise<RiderIntercityList> => {
  const res = await appAxios.get("/intercity/rider/trips");
  return res.data;
};

export const setRiderIntercityOptIn = async (enabled: boolean): Promise<boolean> => {
  const res = await appAxios.patch("/intercity/rider/opt-in", { enabled });
  return res.data?.optedIn === true;
};

export const claimIntercityTrip = async (id: string): Promise<IntercityTrip> => {
  const res = await appAxios.post(`/intercity/${id}/claim`);
  return res.data?.trip;
};

export const releaseIntercityTrip = async (id: string): Promise<IntercityTrip> => {
  const res = await appAxios.post(`/intercity/${id}/release`);
  return res.data?.trip;
};

/** Returns the live ride the trip became. */
export const startIntercityTrip = async (id: string): Promise<any> => {
  const res = await appAxios.post(`/intercity/${id}/start`);
  return res.data?.ride;
};

/** Readable message from an API error. */
export const apiErrorMessage = (error: any, fallback: string): string =>
  error?.response?.data?.msg || error?.response?.data?.message || error?.message || fallback;

/** "Sat 14 Dec, 09:30" in the phone's time (Ghana: GMT all year). */
export function formatPickupTime(iso: string | null | undefined): string {
  if (!iso) return "Now";
  const d = new Date(iso);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${days[d.getDay()]} ${d.getDate()} ${months[d.getMonth()]}, ${hh}:${mm}`;
}

export const shortPlace = (p?: { address?: string } | null) =>
  String(p?.address || "").split(",")[0].trim() || "—";

export function intercityStatusLabel(trip: IntercityTrip): string {
  switch (trip.status) {
    case "AWAITING_PAYMENT":
      return "Waiting for payment";
    case "OPEN":
      return trip.scheduledFor ? "Paid · finding a driver" : "Paid · looking for a driver";
    case "ACCEPTED":
      return "Driver confirmed";
    case "ON_TRIP":
      return "On the way";
    case "COMPLETED":
      return "Completed";
    case "CANCELLED":
      return "Cancelled";
    case "EXPIRED":
      return "Not paid";
    default:
      return trip.status;
  }
}
