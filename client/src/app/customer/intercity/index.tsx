// The customer's out-of-town trips: upcoming first, then past.
import React, { useCallback, useState } from "react";
import { View, FlatList, TouchableOpacity, RefreshControl, StyleSheet } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import CustomText from "@/components/shared/CustomText";
import { ScreenHeader, StatusPill, tripStyles as S } from "@/components/shared/IntercityTripParts";
import { RideHomeTheme as T } from "@/styles/rideHomeTheme";
import { formatCurrency } from "@/utils/Constants";
import {
  fetchMyIntercityTrips,
  formatPickupTime,
  shortPlace,
  type IntercityTrip,
} from "@/service/intercityService";

const LIVE = ["AWAITING_PAYMENT", "OPEN", "ACCEPTED", "ON_TRIP"];

export default function MyIntercityTrips() {
  const [trips, setTrips] = useState<IntercityTrip[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const list = await fetchMyIntercityTrips();
      const live = list.filter((t) => LIVE.includes(t.status));
      const past = list.filter((t) => !LIVE.includes(t.status));
      setTrips([...live, ...past]);
    } catch {
      setTrips((prev) => prev ?? []);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  return (
    <View style={S.screen}>
      <ScreenHeader title="Out-of-town trips" />
      <FlatList
        data={trips ?? []}
        keyExtractor={(t) => t._id}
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
        ListEmptyComponent={
          trips ? (
            <View style={styles.empty}>
              <Ionicons name="car-outline" size={36} color={T.inkSoft} />
              <CustomText fontFamily="SemiBold" fontSize={15} style={{ color: T.ink, marginTop: 8 }}>
                No out-of-town trips yet
              </CustomText>
              <CustomText fontSize={13} style={{ color: T.inkMuted, textAlign: "center", marginTop: 4 }}>
                Book a ride to another town and choose a car. You can go now or schedule it.
              </CustomText>
            </View>
          ) : null
        }
        renderItem={({ item }) => (
          <TouchableOpacity
            style={styles.card}
            activeOpacity={0.85}
            onPress={() => router.push({ pathname: "/customer/intercity/[id]", params: { id: item._id } })}
          >
            <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 8 }}>
              <CustomText fontFamily="Bold" fontSize={15} style={{ color: T.ink, flex: 1 }} numberOfLines={1}>
                {shortPlace(item.pickup)} → {shortPlace(item.drop)}
              </CustomText>
              <CustomText fontFamily="SemiBold" fontSize={14} style={{ color: T.ink }}>
                {formatCurrency(item.fare)}
              </CustomText>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <CustomText fontSize={13} style={{ color: T.inkMuted }}>
                {formatPickupTime(item.scheduledFor || item.createdAt)}
              </CustomText>
              <StatusPill trip={item} />
            </View>
          </TouchableOpacity>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: "#fff", borderRadius: 16, padding: 14, borderWidth: 1, borderColor: T.border },
  empty: { alignItems: "center", padding: 32 },
});
