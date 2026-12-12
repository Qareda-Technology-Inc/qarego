// One out-of-town trip, for the customer: status, driver, pay (if unpaid), track, cancel.
import React, { useCallback, useEffect, useState } from "react";
import { View, ScrollView, TouchableOpacity, Alert, ActivityIndicator, RefreshControl } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import CustomText from "@/components/shared/CustomText";
import CustomButton from "@/components/shared/CustomButton";
import PaymentCheckoutModal from "@/components/shared/PaymentCheckoutModal";
import { PersonCard, RouteBlock, ScreenHeader, StatusPill, tripStyles as S } from "@/components/shared/IntercityTripParts";
import { RideHomeTheme as T } from "@/styles/rideHomeTheme";
import { formatCurrency } from "@/utils/Constants";
import {
  apiErrorMessage,
  cancelIntercityTrip,
  fetchIntercityTrip,
  payIntercityTrip,
  type IntercityPerson,
  type IntercityTrip,
} from "@/service/intercityService";

const LIVE = ["AWAITING_PAYMENT", "OPEN", "ACCEPTED", "ON_TRIP"];

function statusNote(trip: IntercityTrip): string | null {
  switch (trip.status) {
    case "AWAITING_PAYMENT":
      return "Your trip is booked once it's paid. Unpaid bookings are dropped after 20 minutes.";
    case "OPEN":
      return trip.scheduledFor
        ? "Paid. We've told car drivers who do out-of-town trips. You'll get a notification when one accepts. If nobody does, you get a full refund."
        : "Paid. We're offering your trip to drivers now.";
    case "ACCEPTED":
      return "Your driver will start the trip shortly before pickup time. You can track them here once they set off.";
    case "ON_TRIP":
      return "Your driver is on the way or you're on your trip.";
    case "CANCELLED": {
      const refund = trip.refund?.amount ? formatCurrency(trip.refund.amount) : null;
      const refundState =
        trip.refund?.status === "processed"
          ? `${refund} was refunded to you.`
          : trip.refund?.status === "requested"
            ? `${refund} is being refunded to you. It usually arrives within a few days.`
            : trip.refund?.status === "failed"
              ? `Your ${refund} refund needs QareGO's help. Our team will send it.`
              : "";
      const fee = trip.cancelFee ? ` ${formatCurrency(trip.cancelFee)} went to the driver as cancellation pay.` : "";
      const why = trip.cancelReason && trip.cancelledBy !== "CUSTOMER" ? `${trip.cancelReason}. ` : "";
      return `${why}${refundState}${fee}`.trim() || null;
    }
    case "EXPIRED":
      return "This booking wasn't paid, so it was dropped. You haven't been charged.";
    default:
      return null;
  }
}

export default function IntercityTripScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [trip, setTrip] = useState<IntercityTrip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setTrip(await fetchIntercityTrip(String(id)));
      setError(null);
    } catch (e: any) {
      setError(apiErrorMessage(e, "Could not load the trip"));
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  // Keep it fresh while the trip is still going.
  const live = !!trip && LIVE.includes(trip.status);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [live, load]);

  const pay = async () => {
    if (!trip) return;
    setBusy(true);
    try {
      const payment = await payIntercityTrip(trip._id);
      if (payment.status === "success") return load();
      if (payment.checkoutUrl) setCheckoutUrl(payment.checkoutUrl);
    } catch (e: any) {
      Alert.alert("Payment unavailable", apiErrorMessage(e, "Please try again."));
    } finally {
      setBusy(false);
    }
  };

  const confirmCancel = () => {
    if (!trip) return;
    const q = trip.cancelQuote;
    const msg =
      trip.status === "AWAITING_PAYMENT"
        ? "Drop this unpaid booking?"
        : q && q.fee > 0
          ? `Your driver has accepted and pickup is close, so ${formatCurrency(q.fee)} goes to the driver. You get ${formatCurrency(q.refund)} back.`
          : `Cancelling now is free. You get the full ${formatCurrency(q?.refund ?? trip.fare)} back.`;
    Alert.alert("Cancel this trip?", msg, [
      { text: "Keep trip", style: "cancel" },
      {
        text: "Cancel trip",
        style: "destructive",
        onPress: async () => {
          setBusy(true);
          try {
            const res = await cancelIntercityTrip(trip._id);
            Alert.alert("Trip cancelled", res.message);
            await load();
          } catch (e: any) {
            Alert.alert("Couldn't cancel", apiErrorMessage(e, "Please try again."));
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  };

  if (!trip) {
    return (
      <View style={S.screen}>
        <ScreenHeader title="Out-of-town trip" />
        <View style={{ padding: 24, alignItems: "center" }}>
          {error ? (
            <>
              <CustomText style={{ color: T.inkMuted, textAlign: "center", marginBottom: 12 }}>{error}</CustomText>
              <CustomButton title="Try again" onPress={load} />
            </>
          ) : (
            <ActivityIndicator />
          )}
        </View>
      </View>
    );
  }

  const rider = trip.rider && typeof trip.rider === "object" ? (trip.rider as IntercityPerson) : null;
  const note = statusNote(trip);

  return (
    <View style={S.screen}>
      <ScreenHeader title="Out-of-town trip" />
      <ScrollView
        contentContainerStyle={S.body}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
          />
        }
      >
        <StatusPill trip={trip} />
        {note ? (
          <CustomText fontSize={13} style={S.note}>
            {note}
          </CustomText>
        ) : null}

        {rider ? <PersonCard title="Your driver" person={rider} showCar /> : null}
        <RouteBlock trip={trip} />

        {trip.status === "AWAITING_PAYMENT" ? (
          <CustomButton title={`Pay ${formatCurrency(trip.fare)}`} onPress={pay} loading={busy} disabled={busy} />
        ) : null}
        {trip.status === "ON_TRIP" && trip.ride ? (
          <CustomButton
            title="Track your driver"
            onPress={() => router.push({ pathname: "/customer/liveride", params: { id: String(trip.ride) } })}
          />
        ) : null}
        {LIVE.includes(trip.status) && trip.status !== "ON_TRIP" ? (
          <TouchableOpacity style={S.dangerBtn} onPress={confirmCancel} disabled={busy}>
            <CustomText fontFamily="SemiBold" fontSize={14} style={{ color: "#B91C1C" }}>
              {trip.status === "AWAITING_PAYMENT" ? "Drop this booking" : "Cancel trip"}
            </CustomText>
          </TouchableOpacity>
        ) : null}
      </ScrollView>

      <PaymentCheckoutModal
        visible={!!checkoutUrl}
        checkoutUrl={checkoutUrl}
        onSuccess={() => {
          setCheckoutUrl(null);
          setTimeout(load, 1500);
        }}
        onCancel={() => setCheckoutUrl(null)}
        onClose={() => {
          setCheckoutUrl(null);
          load();
        }}
      />
    </View>
  );
}
