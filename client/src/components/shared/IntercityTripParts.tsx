// Pieces shared by the customer's and the driver's out-of-town trip screens.
import React from "react";
import { View, TouchableOpacity, StyleSheet, Linking } from "react-native";
import { Ionicons, MaterialIcons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import CustomText from "@/components/shared/CustomText";
import { RideHomeTheme as T } from "@/styles/rideHomeTheme";
import { formatCurrency } from "@/utils/Constants";
import {
  formatPickupTime,
  intercityStatusLabel,
  type IntercityPerson,
  type IntercityTrip,
} from "@/service/intercityService";

export function ScreenHeader({
  title,
  onBack,
  fallback = "/customer/home",
}: {
  title: string;
  onBack?: () => void;
  /** Where Back goes when there's no screen to return to (opened from a notification). */
  fallback?: "/customer/home" | "/rider/home";
}) {
  const insets = useSafeAreaInsets();
  const back = () => {
    if (onBack) return onBack();
    if (router.canGoBack()) router.back();
    else router.replace(fallback);
  };
  return (
    <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
      <TouchableOpacity onPress={back} style={styles.backBtn} accessibilityLabel="Go back">
        <MaterialIcons name="arrow-back-ios" size={20} color={T.ink} />
      </TouchableOpacity>
      <CustomText fontFamily="Bold" fontSize={18} style={{ color: T.ink, flex: 1 }}>
        {title}
      </CustomText>
    </View>
  );
}

const STATUS_COLORS: Record<string, { bg: string; fg: string }> = {
  AWAITING_PAYMENT: { bg: "#FEF3C7", fg: "#92400E" },
  OPEN: { bg: "#E0F2FE", fg: "#075985" },
  ACCEPTED: { bg: "#DCFCE7", fg: "#166534" },
  ON_TRIP: { bg: "#DCFCE7", fg: "#166534" },
  COMPLETED: { bg: "#F1F5F9", fg: "#334155" },
  CANCELLED: { bg: "#FEE2E2", fg: "#991B1B" },
  EXPIRED: { bg: "#F1F5F9", fg: "#64748B" },
};

export function StatusPill({ trip, label }: { trip: IntercityTrip; label?: string }) {
  const c = STATUS_COLORS[trip.status] || STATUS_COLORS.COMPLETED;
  return (
    <View style={[styles.pill, { backgroundColor: c.bg }]}>
      <CustomText fontFamily="SemiBold" fontSize={12} style={{ color: c.fg }}>
        {label || intercityStatusLabel(trip)}
      </CustomText>
    </View>
  );
}

export function RouteBlock({ trip }: { trip: IntercityTrip }) {
  return (
    <View style={styles.card}>
      <View style={styles.routeRow}>
        <View style={[styles.dot, { backgroundColor: "#22C55E" }]} />
        <CustomText fontSize={14} style={styles.routeText} numberOfLines={2}>
          {trip.pickup?.address}
        </CustomText>
      </View>
      <View style={styles.routeLine} />
      <View style={styles.routeRow}>
        <View style={[styles.dot, { backgroundColor: "#EF4444" }]} />
        <CustomText fontSize={14} style={styles.routeText} numberOfLines={2}>
          {trip.drop?.address}
        </CustomText>
      </View>
      <View style={styles.divider} />
      <InfoRow icon="time-outline" label="Pickup" value={formatPickupTime(trip.scheduledFor)} />
      <InfoRow icon="people-outline" label="Passengers" value={String(trip.passengers || 1)} />
      <InfoRow icon="navigate-outline" label="Distance" value={`About ${Math.round(trip.distance)} km (straight line)`} />
      <InfoRow icon="cash-outline" label="Fare" value={`${formatCurrency(trip.fare)}${trip.paymentStatus === "PAID" || trip.paymentStatus?.includes("REFUNDED") ? " · paid" : ""}`} />
      {trip.note ? <InfoRow icon="chatbox-ellipses-outline" label="Note" value={trip.note} /> : null}
    </View>
  );
}

export function InfoRow({ icon, label, value }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Ionicons name={icon} size={16} color={T.inkMuted} />
      <CustomText fontSize={13} style={{ color: T.inkMuted, width: 84 }}>
        {label}
      </CustomText>
      <CustomText fontFamily="SemiBold" fontSize={13} style={{ color: T.ink, flex: 1 }}>
        {value}
      </CustomText>
    </View>
  );
}

export function PersonCard({ title, person, showCar }: { title: string; person: IntercityPerson; showCar?: boolean }) {
  const v = person.driverDetails?.vehicle;
  const car = showCar && v ? [v.color, v.make, v.model].filter(Boolean).join(" ") : "";
  return (
    <View style={styles.card}>
      <CustomText fontSize={12} style={{ color: T.inkMuted, marginBottom: 6 }}>
        {title}
      </CustomText>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={styles.avatar}>
          <Ionicons name="person" size={22} color={T.inkMuted} />
        </View>
        <View style={{ flex: 1 }}>
          <CustomText fontFamily="Bold" fontSize={16} style={{ color: T.ink }}>
            {person.name || "—"}
          </CustomText>
          {person.averageRating ? (
            <CustomText fontSize={12} style={{ color: T.inkMuted }}>
              ★ {Number(person.averageRating).toFixed(1)}
              {person.totalRatings ? ` (${person.totalRatings})` : ""}
            </CustomText>
          ) : null}
          {car ? (
            <CustomText fontSize={12} style={{ color: T.inkMuted }}>
              {car}
              {v?.plateNumber ? ` · ${v.plateNumber}` : ""}
            </CustomText>
          ) : null}
        </View>
        {person.phone ? (
          <TouchableOpacity
            style={styles.callBtn}
            onPress={() => Linking.openURL(`tel:${person.phone}`)}
            accessibilityLabel={`Call ${person.name || ""}`}
          >
            <Ionicons name="call" size={18} color="#fff" />
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  );
}

export const tripStyles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#F4F7FB" },
  body: { padding: 16, paddingBottom: 40, gap: 12 },
  note: { color: T.inkMuted, lineHeight: 18 },
  dangerBtn: {
    borderWidth: 1,
    borderColor: "#FCA5A5",
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: "center",
    backgroundColor: "#fff",
  },
});

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 10,
    backgroundColor: "#fff",
    borderBottomWidth: 1,
    borderBottomColor: T.border,
  },
  backBtn: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  pill: { alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  card: { backgroundColor: "#fff", borderRadius: 16, padding: 14, borderWidth: 1, borderColor: T.border },
  routeRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  routeText: { color: T.ink, flex: 1 },
  routeLine: { width: 2, height: 16, backgroundColor: T.border, marginLeft: 4, marginVertical: 2 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  divider: { height: 1, backgroundColor: T.border, marginVertical: 12 },
  infoRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginVertical: 3 },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: T.surfaceMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  callBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#16A34A",
    alignItems: "center",
    justifyContent: "center",
  },
});
