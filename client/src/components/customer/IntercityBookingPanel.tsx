// Out-of-town car trip booking, shown in the ride booking sheet when the trip is long enough
// (Settings → Out-of-town trips). Car only, paid upfront by MoMo/card, now or scheduled.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, TouchableOpacity, StyleSheet, ScrollView, TextInput, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import CustomText from "@/components/shared/CustomText";
import CustomButton from "@/components/shared/CustomButton";
import PaymentCheckoutModal from "@/components/shared/PaymentCheckoutModal";
import { RideHomeTheme as T } from "@/styles/rideHomeTheme";
import { Colors, formatCurrency } from "@/utils/Constants";
import { calculateIntercityFare, intercityCancelSplit, type IntercityPolicy } from "@/utils/intercityFare";
import {
  apiErrorMessage,
  createIntercityTrip,
  fetchIntercityTrip,
  payIntercityTrip,
  type IntercityTrip,
} from "@/service/intercityService";
import { useRequestId } from "@/utils/useRequestId";
import { requireAccount } from "@/utils/guest";
import { openMomoComingSoon, useMomoPayAvailable } from "@/utils/momo";

type Place = { address: string; latitude: number; longitude: number };

type Props = {
  policy: IntercityPolicy;
  pickup: Place;
  drop: Place;
  /** Straight-line km (what the price is based on). */
  distanceKm: number;
  online: boolean;
};

const HOUR = 3_600_000;
const SLOT_MINUTES = 30;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const two = (n: number) => String(n).padStart(2, "0");

/** Days the customer can pick, from the earliest allowed pickup to the booking limit. */
function bookableDays(policy: IntercityPolicy, now: Date): Date[] {
  const first = startOfDay(new Date(now.getTime() + policy.minHoursAhead * HOUR));
  const days: Date[] = [];
  for (let i = 0; i < Math.min(policy.maxDaysAhead, 30); i++) {
    days.push(new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
  }
  return days;
}

/** Half-hour pickup times on a day that are far enough ahead. */
function bookableSlots(day: Date, policy: IntercityPolicy, now: Date): Date[] {
  const earliest = now.getTime() + policy.minHoursAhead * HOUR;
  const latest = now.getTime() + policy.maxDaysAhead * 24 * HOUR;
  const slots: Date[] = [];
  for (let m = 0; m < 24 * 60; m += SLOT_MINUTES) {
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(m / 60), m % 60);
    if (at.getTime() >= earliest && at.getTime() <= latest) slots.push(at);
  }
  return slots;
}

function dayLabel(d: Date, now: Date): string {
  const diff = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / (24 * HOUR));
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  return `${DAY_NAMES[d.getDay()]} ${d.getDate()}`;
}

export default function IntercityBookingPanel({ policy, pickup, drop, distanceKm, online }: Props) {
  const momoPayAvailable = useMomoPayAvailable();
  const [now] = useState(() => new Date());
  const [when, setWhen] = useState<"NOW" | "LATER">("NOW");
  const days = useMemo(() => bookableDays(policy, now), [policy, now]);
  const [dayIndex, setDayIndex] = useState(0);
  const slots = useMemo(() => (days[dayIndex] ? bookableSlots(days[dayIndex], policy, now) : []), [days, dayIndex, policy, now]);
  const [slot, setSlot] = useState<Date | null>(null);
  const [passengers, setPassengers] = useState(1);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [trip, setTrip] = useState<IntercityTrip | null>(null);
  const [confirming, setConfirming] = useState(false);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A day without times left (e.g. late today) moves on to the next.
  useEffect(() => {
    if (when === "LATER" && days[dayIndex] && slots.length === 0 && dayIndex < days.length - 1) {
      setDayIndex((i) => i + 1);
    }
  }, [when, slots.length, dayIndex, days]);
  useEffect(() => {
    if (slot && !slots.some((s) => s.getTime() === slot.getTime())) setSlot(null);
  }, [slots, slot]);
  useEffect(() => () => {
    if (pollRef.current) clearTimeout(pollRef.current);
  }, []);

  const fare = useMemo(() => calculateIntercityFare(distanceKm, policy), [distanceKm, policy]);
  const lateFee = useMemo(() => intercityCancelSplit(fare, policy.cancelFeeRate).fee, [fare, policy.cancelFeeRate]);
  const scheduledFor = when === "LATER" ? slot : null;

  const clientRequestId = useRequestId(
    JSON.stringify([pickup.latitude, pickup.longitude, drop.latitude, drop.longitude, scheduledFor?.toISOString() ?? null, passengers, note.trim(), fare])
  );

  /** After the checkout: wait for the payment to be confirmed, then go to the trip. */
  const waitForPayment = useCallback((tripId: string, attempt = 0) => {
    setConfirming(true);
    fetchIntercityTrip(tripId)
      .then((t) => {
        setTrip(t);
        if (t.paymentStatus === "PAID") {
          setConfirming(false);
          if (!t.scheduledFor && t.ride) {
            router.replace({ pathname: "/customer/liveride", params: { id: String(t.ride) } });
          } else {
            router.replace({ pathname: "/customer/intercity/[id]", params: { id: t._id } });
          }
          return;
        }
        if (attempt >= 15) {
          setConfirming(false);
          router.replace({ pathname: "/customer/intercity/[id]", params: { id: tripId } });
          return;
        }
        pollRef.current = setTimeout(() => waitForPayment(tripId, attempt + 1), 3000);
      })
      .catch(() => {
        if (attempt >= 15) {
          setConfirming(false);
          return;
        }
        pollRef.current = setTimeout(() => waitForPayment(tripId, attempt + 1), 3000);
      });
  }, []);

  const handleBook = async () => {
    if (!requireAccount("book an out-of-town trip")) return;
    if (!momoPayAvailable) {
      openMomoComingSoon("pay");
      return;
    }
    if (when === "LATER" && !slot) {
      Alert.alert("Choose a pickup time", "Pick a day and time for your trip.");
      return;
    }
    setBusy(true);
    try {
      let current = trip;
      let payment;
      if (current && current.status === "AWAITING_PAYMENT") {
        payment = await payIntercityTrip(current._id);
      } else {
        const res = await createIntercityTrip({
          pickup,
          drop,
          scheduledFor: scheduledFor ? scheduledFor.toISOString() : null,
          passengers,
          note: note.trim() || undefined,
          expectedFare: fare,
          clientRequestId,
        });
        current = res.trip;
        payment = res.payment;
        setTrip(res.trip);
      }
      if (payment?.status === "success") {
        waitForPayment(current!._id);
        return;
      }
      if (!payment?.checkoutUrl) {
        Alert.alert("Payment unavailable", "Could not open the payment page. Please try again.");
        return;
      }
      setCheckoutUrl(payment.checkoutUrl);
    } catch (error: any) {
      Alert.alert("Couldn't book the trip", apiErrorMessage(error, "Please try again."));
    } finally {
      setBusy(false);
    }
  };

  const fmtSlot = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`;
  const chosenLabel = slot
    ? `${dayLabel(slot, now)}, ${slot.getDate()} ${MONTHS[slot.getMonth()]} at ${fmtSlot(slot)}`
    : null;

  return (
    <View>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <CustomText fontFamily="Bold" fontSize={22} style={{ color: T.ink }}>
            Out-of-town trip
          </CustomText>
          <CustomText fontSize={13} style={{ color: T.inkMuted, marginTop: 2 }}>
            A car for the whole journey, paid upfront
          </CustomText>
        </View>
        <View style={styles.chip}>
          <Ionicons name="navigate" size={14} color={Colors.theme} />
          <CustomText fontFamily="SemiBold" fontSize={12} style={{ color: Colors.theme }}>
            {distanceKm.toFixed(0)} km
          </CustomText>
        </View>
      </View>

      <CustomText fontFamily="SemiBold" fontSize={14} style={styles.label}>
        When do you want to leave?
      </CustomText>
      <View style={styles.segment}>
        {(["NOW", "LATER"] as const).map((k) => (
          <TouchableOpacity
            key={k}
            style={[styles.segBtn, when === k && styles.segBtnActive]}
            onPress={() => setWhen(k)}
            activeOpacity={0.85}
          >
            <Ionicons name={k === "NOW" ? "flash-outline" : "calendar-outline"} size={16} color={when === k ? T.ink : T.inkSoft} />
            <CustomText fontFamily="SemiBold" fontSize={13} style={{ color: when === k ? T.ink : T.inkSoft }}>
              {k === "NOW" ? "Now" : "Schedule"}
            </CustomText>
          </TouchableOpacity>
        ))}
      </View>

      {when === "LATER" ? (
        <View style={{ marginBottom: 6 }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
            {days.map((d, i) => (
              <TouchableOpacity
                key={d.toISOString()}
                style={[styles.dayChip, i === dayIndex && styles.chipActive]}
                onPress={() => setDayIndex(i)}
              >
                <CustomText fontFamily="SemiBold" fontSize={12} style={{ color: i === dayIndex ? T.ink : T.inkMuted }}>
                  {dayLabel(d, now)}
                </CustomText>
                <CustomText fontSize={11} style={{ color: T.inkSoft }}>
                  {d.getDate()} {MONTHS[d.getMonth()]}
                </CustomText>
              </TouchableOpacity>
            ))}
          </ScrollView>
          {slots.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
              {slots.map((s) => {
                const active = slot?.getTime() === s.getTime();
                return (
                  <TouchableOpacity key={s.toISOString()} style={[styles.timeChip, active && styles.chipActive]} onPress={() => setSlot(s)}>
                    <CustomText fontFamily="SemiBold" fontSize={13} style={{ color: active ? T.ink : T.inkMuted }}>
                      {fmtSlot(s)}
                    </CustomText>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          ) : (
            <CustomText fontSize={12} style={{ color: T.inkMuted, marginVertical: 6 }}>
              No times left on this day. Pick another day.
            </CustomText>
          )}
          <CustomText fontSize={12} style={{ color: T.inkMuted, marginTop: 4 }}>
            {chosenLabel ? `Pickup: ${chosenLabel}` : `Book from ${policy.minHoursAhead} hours to ${policy.maxDaysAhead} days ahead.`}
          </CustomText>
        </View>
      ) : (
        <CustomText fontSize={12} style={{ color: T.inkMuted, marginBottom: 6 }}>
          We'll offer your trip to car drivers who do out-of-town trips. If none accepts within 10 minutes, you get a full refund.
        </CustomText>
      )}

      <View style={styles.row}>
        <View style={{ flex: 1 }}>
          <CustomText fontFamily="SemiBold" fontSize={14} style={{ color: T.ink }}>
            Passengers
          </CustomText>
          <CustomText fontSize={12} style={{ color: T.inkMuted }}>
            Up to 4 in a car
          </CustomText>
        </View>
        <View style={styles.stepper}>
          <TouchableOpacity onPress={() => setPassengers((p) => Math.max(1, p - 1))} style={styles.stepBtn} accessibilityLabel="Fewer passengers">
            <Ionicons name="remove" size={18} color={T.ink} />
          </TouchableOpacity>
          <CustomText fontFamily="Bold" fontSize={16} style={{ color: T.ink, minWidth: 22, textAlign: "center" }}>
            {passengers}
          </CustomText>
          <TouchableOpacity onPress={() => setPassengers((p) => Math.min(4, p + 1))} style={styles.stepBtn} accessibilityLabel="More passengers">
            <Ionicons name="add" size={18} color={T.ink} />
          </TouchableOpacity>
        </View>
      </View>

      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder="Note for the driver (luggage, stops…)"
        placeholderTextColor={T.inkSoft}
        style={styles.input}
        maxLength={300}
        multiline
      />

      <View style={styles.priceCard}>
        <View style={styles.priceRow}>
          <View style={{ flex: 1 }}>
            <CustomText fontFamily="SemiBold" fontSize={14} style={{ color: T.ink }}>
              Car · whole journey
            </CustomText>
            <CustomText fontSize={12} style={{ color: T.inkMuted }}>
              Includes the driver's drive back
            </CustomText>
          </View>
          <CustomText fontFamily="Bold" fontSize={20} style={{ color: T.ink }}>
            {formatCurrency(fare)}
          </CustomText>
        </View>
        <View style={styles.divider} />
        <View style={styles.policyRow}>
          <Ionicons name="card-outline" size={15} color={T.inkMuted} />
          <CustomText fontSize={12} style={styles.policyText}>
            Pay now by mobile money or card. No cash on this trip.
          </CustomText>
        </View>
        <View style={styles.policyRow}>
          <Ionicons name="refresh-outline" size={15} color={T.inkMuted} />
          <CustomText fontSize={12} style={styles.policyText}>
            Free cancellation until a driver accepts, or up to {policy.cancelFreeHours} hours before pickup.
            {lateFee > 0 ? ` After that, ${formatCurrency(lateFee)} goes to the driver and the rest is refunded.` : ""}
          </CustomText>
        </View>
      </View>

      <CustomButton
        title={
          !online
            ? "Waiting for connection…"
            : confirming
              ? "Confirming payment…"
              : `Pay ${formatCurrency(fare)} and book`
        }
        disabled={!online || busy || confirming || (when === "LATER" && !slot)}
        loading={busy || confirming}
        onPress={handleBook}
      />

      <PaymentCheckoutModal
        visible={!!checkoutUrl}
        checkoutUrl={checkoutUrl}
        onSuccess={() => {
          setCheckoutUrl(null);
          if (trip) waitForPayment(trip._id);
        }}
        onCancel={() => setCheckoutUrl(null)}
        onClose={() => {
          setCheckoutUrl(null);
          // They may have paid and closed the page: check once.
          if (trip) waitForPayment(trip._id, 13);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", marginBottom: 14, gap: 10 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: T.surfaceMuted,
  },
  label: { color: T.ink, marginBottom: 8 },
  segment: {
    flexDirection: "row",
    backgroundColor: T.surfaceMuted,
    borderRadius: 12,
    padding: 4,
    marginBottom: 10,
  },
  segBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
  },
  segBtnActive: { backgroundColor: "#fff", ...T.shadow.card },
  chipRow: { gap: 8, paddingVertical: 4 },
  dayChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: T.border,
    alignItems: "center",
    minWidth: 72,
  },
  timeChip: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: T.border,
  },
  chipActive: { borderColor: Colors.primary, backgroundColor: "#FEF9C3" },
  row: { flexDirection: "row", alignItems: "center", marginVertical: 12 },
  stepper: { flexDirection: "row", alignItems: "center", gap: 10 },
  stepBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: T.border,
    alignItems: "center",
    justifyContent: "center",
  },
  input: {
    borderWidth: 1,
    borderColor: T.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 44,
    fontSize: 14,
    color: T.ink,
    marginBottom: 12,
  },
  priceCard: {
    borderWidth: 1,
    borderColor: T.border,
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
    backgroundColor: "#fff",
  },
  priceRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  divider: { height: 1, backgroundColor: T.border, marginVertical: 10 },
  policyRow: { flexDirection: "row", gap: 8, marginTop: 4 },
  policyText: { color: T.inkMuted, flex: 1, lineHeight: 17 },
});
