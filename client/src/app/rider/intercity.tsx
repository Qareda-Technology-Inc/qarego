// Driver: out-of-town trips. Switch them on (car drivers), take scheduled trips customers have
// paid for, start them near pickup time, or drop one you can't make.
import React, { useCallback, useEffect, useState } from "react";
import { View, ScrollView, TouchableOpacity, Switch, Alert, RefreshControl, StyleSheet, ActivityIndicator } from "react-native";
import { useFocusEffect } from "expo-router";
import CustomText from "@/components/shared/CustomText";
import CustomButton from "@/components/shared/CustomButton";
import { InfoRow, PersonCard, ScreenHeader, StatusPill, tripStyles as S } from "@/components/shared/IntercityTripParts";
import { RideHomeTheme as T } from "@/styles/rideHomeTheme";
import { formatCurrency } from "@/utils/Constants";
import { openAssignedRiderRide } from "@/service/rideService";
import {
  apiErrorMessage,
  claimIntercityTrip,
  fetchRiderIntercityTrips,
  formatPickupTime,
  releaseIntercityTrip,
  setRiderIntercityOptIn,
  shortPlace,
  startIntercityTrip,
  type IntercityPerson,
  type IntercityTrip,
  type RiderIntercityList,
} from "@/service/intercityService";

const START_BEFORE_MS = 60 * 60 * 1000;

function TripSummary({ trip }: { trip: IntercityTrip }) {
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 6 }}>
        <CustomText fontFamily="Bold" fontSize={15} style={{ color: T.ink, flex: 1 }} numberOfLines={1}>
          {shortPlace(trip.pickup)} → {shortPlace(trip.drop)}
        </CustomText>
        <CustomText fontFamily="Bold" fontSize={15} style={{ color: T.ink }}>
          {formatCurrency(trip.fare)}
        </CustomText>
      </View>
      <InfoRow icon="time-outline" label="Pickup" value={formatPickupTime(trip.scheduledFor)} />
      <InfoRow icon="location-outline" label="From" value={trip.pickup.address} />
      <InfoRow icon="flag-outline" label="To" value={trip.drop.address} />
      <InfoRow icon="navigate-outline" label="Distance" value={`About ${Math.round(trip.distance)} km (straight line)`} />
      <InfoRow icon="people-outline" label="Passengers" value={String(trip.passengers || 1)} />
      {trip.note ? <InfoRow icon="chatbox-ellipses-outline" label="Note" value={trip.note} /> : null}
    </>
  );
}

export default function RiderIntercity() {
  const [data, setData] = useState<RiderIntercityList | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      setData(await fetchRiderIntercityTrips());
      setNow(Date.now());
    } catch (e: any) {
      Alert.alert("Couldn't load trips", apiErrorMessage(e, "Please try again."));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
      const t = setInterval(load, 30000);
      return () => clearInterval(t);
    }, [load])
  );
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    try {
      await fn();
    } catch (e: any) {
      Alert.alert("Couldn't do that", apiErrorMessage(e, "Please try again."));
    } finally {
      setBusyId(null);
      load();
    }
  };

  const toggleOptIn = (value: boolean) =>
    run("opt-in", async () => {
      await setRiderIntercityOptIn(value);
    });

  const take = (trip: IntercityTrip) =>
    Alert.alert(
      "Take this trip?",
      `You're agreeing to drive ${shortPlace(trip.pickup)} → ${shortPlace(trip.drop)} on ${formatPickupTime(trip.scheduledFor)}. The customer has paid ${formatCurrency(trip.fare)}. It's added to your balance after the trip, less commission. If you can't make it, drop it early so another driver can take it.`,
      [
        { text: "Not now", style: "cancel" },
        { text: "Take trip", onPress: () => run(trip._id, async () => void (await claimIntercityTrip(trip._id))) },
      ]
    );

  const drop = (trip: IntercityTrip) =>
    Alert.alert(
      "Drop this trip?",
      "The customer is told and the trip goes back to other drivers. You won't be offered it again. Please only drop trips you really can't make.",
      [
        { text: "Keep it", style: "cancel" },
        { text: "Drop trip", style: "destructive", onPress: () => run(trip._id, async () => void (await releaseIntercityTrip(trip._id))) },
      ]
    );

  const start = (trip: IntercityTrip) =>
    run(trip._id, async () => {
      const ride = await startIntercityTrip(trip._id);
      if (ride?._id) openAssignedRiderRide(String(ride._id));
    });

  if (!data) {
    return (
      <View style={S.screen}>
        <ScreenHeader title="Out-of-town trips" fallback="/rider/home" />
        <ActivityIndicator style={{ marginTop: 32 }} />
      </View>
    );
  }

  return (
    <View style={S.screen}>
      <ScreenHeader title="Out-of-town trips" fallback="/rider/home" />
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
        {!data.enabled ? (
          <CustomText fontSize={13} style={S.note}>
            Out-of-town trips aren't running yet. You'll be able to switch them on here when they start.
          </CustomText>
        ) : !data.isCarDriver ? (
          <CustomText fontSize={13} style={S.note}>
            Out-of-town trips are for car drivers. Your vehicle is registered as a motorbike or tricycle.
          </CustomText>
        ) : (
          <View style={styles.card}>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <View style={{ flex: 1, paddingRight: 12 }}>
                <CustomText fontFamily="SemiBold" fontSize={15} style={{ color: T.ink }}>
                  Take out-of-town trips
                </CustomText>
                <CustomText fontSize={12} style={{ color: T.inkMuted, marginTop: 2 }}>
                  Longer car trips to other towns, paid upfront by the customer. The price includes your drive back.
                </CustomText>
              </View>
              <Switch value={data.optedIn} onValueChange={toggleOptIn} disabled={busyId === "opt-in"} />
            </View>
          </View>
        )}

        {data.mine.length ? (
          <CustomText fontFamily="Bold" fontSize={16} style={styles.section}>
            My trips
          </CustomText>
        ) : null}
        {data.mine.map((trip) => {
          const at = trip.scheduledFor ? new Date(trip.scheduledFor).getTime() : now;
          const canStart = trip.status === "ACCEPTED" && now >= at - START_BEFORE_MS;
          const customer = trip.customer && typeof trip.customer === "object" ? (trip.customer as IntercityPerson) : null;
          return (
            <View key={trip._id} style={styles.card}>
              <StatusPill trip={trip} label={trip.status === "ON_TRIP" ? "On trip" : "Yours"} />
              <View style={{ height: 8 }} />
              <TripSummary trip={trip} />
              {customer ? (
                <View style={{ marginTop: 10 }}>
                  <PersonCard title="Customer" person={customer} />
                </View>
              ) : null}
              <View style={{ marginTop: 12, gap: 8 }}>
                {trip.status === "ON_TRIP" && trip.ride ? (
                  <CustomButton title="Open trip" onPress={() => openAssignedRiderRide(String(trip.ride))} />
                ) : (
                  <CustomButton
                    title={canStart ? "Start trip" : `Start from 1 hour before pickup`}
                    disabled={!canStart || busyId === trip._id}
                    loading={busyId === trip._id}
                    onPress={() => start(trip)}
                  />
                )}
                {trip.status === "ACCEPTED" ? (
                  <TouchableOpacity style={S.dangerBtn} onPress={() => drop(trip)} disabled={busyId === trip._id}>
                    <CustomText fontFamily="SemiBold" fontSize={14} style={{ color: "#B91C1C" }}>
                      I can't make it
                    </CustomText>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          );
        })}

        {data.enabled && data.isCarDriver && data.optedIn ? (
          <>
            <CustomText fontFamily="Bold" fontSize={16} style={styles.section}>
              Trips to take
            </CustomText>
            {data.available.length === 0 ? (
              <CustomText fontSize={13} style={S.note}>
                No scheduled trips right now. You'll get a notification when a customer books one. Trips for right
                now arrive as normal offers while you're online.
              </CustomText>
            ) : null}
            {data.available.map((trip) => (
              <View key={trip._id} style={styles.card}>
                <TripSummary trip={trip} />
                <View style={{ marginTop: 12 }}>
                  <CustomButton
                    title="Take trip"
                    loading={busyId === trip._id}
                    disabled={busyId === trip._id}
                    onPress={() => take(trip)}
                  />
                </View>
              </View>
            ))}
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: "#fff", borderRadius: 16, padding: 14, borderWidth: 1, borderColor: T.border },
  section: { color: T.ink, marginTop: 8 },
});
