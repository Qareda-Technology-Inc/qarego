import {
  View,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Image,
  Animated,
  NativeSyntheticEvent,
  NativeScrollEvent,
} from "react-native";
import { RFValue } from "react-native-responsive-fontsize";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { MaterialIcons, Ionicons } from "@expo/vector-icons";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import CustomText from "@/components/shared/CustomText";
import { Colors, formatCurrency } from "@/utils/Constants";
import {
  fetchFoodCheckoutSettings,
  fetchRestaurantMenu,
  MenuItem,
  Restaurant,
  MenuCategoryMeta,
} from "@/service/foodService";
import { useFoodCartStore } from "@/store/foodCartStore";
import { useUserStore } from "@/store/userStore";
import { useMessage } from "@/context/MessageContext";
import { DS } from "@/theme/designSystem";
import { resolveMediaUrl } from "@/utils/mediaUrl";
import MenuCategoryTabs from "@/components/customer/food/MenuCategoryTabs";
import PrescriptionPromptCard from "@/components/customer/food/PrescriptionPromptCard";
import MenuItemCard from "@/components/customer/food/MenuItemCard";
import MenuItemsHorizontalRow from "@/components/customer/food/MenuItemsHorizontalRow";
import MenuItemCustomizeModal from "@/components/customer/food/MenuItemCustomizeModal";
import { itemHasModifiers, type CartModifier } from "@/utils/menuModifiers";
import { ScrollView as GHScrollView } from "react-native-gesture-handler";

const AnimatedGHScrollView = Animated.createAnimatedComponent(GHScrollView);
import {
  STORE_VERTICAL_CONFIG,
  normalizeStoreVertical,
  storeHeroBackground,
} from "@/utils/storeVertical";
import { calculateDistance, calculateFoodDeliveryFee } from "@/utils/mapUtils";
import { isTooFarToDeliver, tooFarMessage } from "@/utils/deliveryRange";
import { useRefetchOnReconnect } from "@/utils/useRefetchOnReconnect";
import {
  ensureUserDeliveryLocation,
  hasValidDeliveryCoords,
} from "@/utils/ensureDeliveryLocation";
import { formatLongDuration } from "@/styles/foodStyles";

const NAV_H = 48;
// Scales with screen height like CustomText (RFValue), so the name, status and tagline
// keep the same room on every phone. ~196pt on an iPhone 17.
const HERO_BODY = RFValue(152);
const STICKY_TABS_H = 50;
/** Scroll until hero image is fully gone */
const COLLAPSE = HERO_BODY;
/** Extra scroll before category row appears (after image hidden) */
const TABS_REVEAL = 36;

function isLightHex(color: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 160;
}

/** Items saved without a category land in "Mains", which only fits food stores. */
function sectionTitle(name: string, vertical: string): string {
  return vertical !== "FOOD" && name === "Mains" ? "Products" : name;
}

const RestaurantMenu = () => {
  const {
    id,
    vertical: verticalParam,
    item: itemParam,
  } = useLocalSearchParams<{ id: string; vertical?: string; item?: string }>();
  const insets = useSafeAreaInsets();
  const { showMessage } = useMessage();
  const scrollY = useRef(new Animated.Value(0)).current;
  const wasCollapsed = useRef(false);

  const stickyBlockH = STICKY_TABS_H;
  const navTop = insets.top + NAV_H;
  const heroExpandedH = insets.top + HERO_BODY;
  /**
   * Scroll offset at which the hero's bottom edge reaches the nav bar. The hero both
   * shrinks and scrolls, so its edge moves faster than the finger; header fades key off this.
   */
  const heroUnderNavAt = (heroExpandedH - navTop) / (1 + heroExpandedH / COLLAPSE);

  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  // The store's own type wins over the link's: some entry points (deep links, the bag icon,
  // "FOOD" defaults) don't know it, and a pharmacy treated as food skips the prescription step.
  const selectedVertical = useMemo(
    () => normalizeStoreVertical(restaurant?.vertical ?? verticalParam),
    [restaurant?.vertical, verticalParam]
  );
  const verticalConfig = STORE_VERTICAL_CONFIG[selectedVertical];
  const accent = verticalConfig.accent;
  const [menu, setMenu] = useState<Record<string, MenuItem[]>>({});
  const [menuCategories, setMenuCategories] = useState<MenuCategoryMeta[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [loading, setLoading] = useState(true);
  const [heroLight, setHeroLight] = useState(true);
  const [stickyInteractive, setStickyInteractive] = useState(false);
  const [customizeItem, setCustomizeItem] = useState<MenuItem | null>(null);
  /** Item a promotion linked to; shown once when the menu loads. */
  const openedItemParam = useRef<string | null>(null);

  const [serviceFeeConfig, setServiceFeeConfig] = useState<{
    fareRates: Record<string, { baseFare: number; perKmRate: number; minimumFare: number }> | null;
  }>({ fareRates: null });
  const [resolvingLocation, setResolvingLocation] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);

  const addItem = useFoodCartStore((s) => s.addItem);
  const cartRestaurantId = useFoodCartStore((s) => s.restaurantId);
  const itemCount = useFoodCartStore((s) => s.itemCount());
  const cartSubtotal = useFoodCartStore((s) => s.subtotal());
  const { location, setLocation } = useUserStore();

  const onScroll = Animated.event(
    [{ nativeEvent: { contentOffset: { y: scrollY } } }],
    {
      useNativeDriver: false,
      listener: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        const y = e.nativeEvent.contentOffset.y;
        setHeroLight(y < heroUnderNavAt * 0.6);
        const collapsed = y >= COLLAPSE;
        const sticky = y >= COLLAPSE + TABS_REVEAL * 0.85;
        setStickyInteractive(sticky);
        if (collapsed !== wasCollapsed.current) {
          wasCollapsed.current = collapsed;
          if (!collapsed) setSelectedCategory("all");
        }
      },
    }
  );

  const heroHeight = scrollY.interpolate({
    inputRange: [0, COLLAPSE],
    outputRange: [heroExpandedH, 0],
    extrapolate: "clamp",
  });

  const heroImageOpacity = scrollY.interpolate({
    inputRange: [0, COLLAPSE * 0.75, COLLAPSE],
    outputRange: [1, 0.35, 0],
    extrapolate: "clamp",
  });

  /** Hero text is gone before it can slide under the transparent nav bar. */
  const heroMetaOpacity = scrollY.interpolate({
    inputRange: [0, heroUnderNavAt * 0.5],
    outputRange: [1, 0],
    extrapolate: "clamp",
  });

  /** White header is opaque by the time the hero edge passes under the nav. */
  const headerBgOpacity = scrollY.interpolate({
    inputRange: [heroUnderNavAt * 0.3, heroUnderNavAt],
    outputRange: [0, 1],
    extrapolate: "clamp",
  });

  /** Categories + pinned title only after hero is fully collapsed */
  const stickyReveal = scrollY.interpolate({
    inputRange: [COLLAPSE, COLLAPSE + TABS_REVEAL],
    outputRange: [0, 1],
    extrapolate: "clamp",
  });

  /** Restaurant name in nav bar (between back and cart) once the header turns white */
  const navTitleOpacity = scrollY.interpolate({
    inputRange: [heroUnderNavAt * 0.6, heroUnderNavAt],
    outputRange: [0, 1],
    extrapolate: "clamp",
  });

  const stickySectionHeight = scrollY.interpolate({
    inputRange: [COLLAPSE, COLLAPSE + TABS_REVEAL],
    outputRange: [0, stickyBlockH],
    extrapolate: "clamp",
  });

  const pinnedSpacer = scrollY.interpolate({
    inputRange: [COLLAPSE, COLLAPSE + TABS_REVEAL],
    outputRange: [0, stickyBlockH],
    extrapolate: "clamp",
  });

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const data = await fetchRestaurantMenu(id);
      setRestaurant(data.restaurant);
      setMenu(data.menu || {});
      setMenuCategories(data.categories || []);
    } finally {
      setLoading(false);
    }
  }, [id]);
  useRefetchOnReconnect(load);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    fetchFoodCheckoutSettings()
      .then((cfg) => {
        if (!cancelled) setServiceFeeConfig({ fareRates: cfg.fareRates ?? null });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      setResolvingLocation(true);
      setLocationError(null);
      const result = await ensureUserDeliveryLocation(location, setLocation);
      if (!active) return;
      if (!result.ok) setLocationError(result.message);
      setResolvingLocation(false);
    })();
    return () => {
      active = false;
    };
  }, [location, setLocation]);

  const categoryList = useMemo(() => {
    const byName = new Map<string, MenuCategoryMeta>();

    for (const c of menuCategories) {
      byName.set(c.name.toLowerCase(), c);
    }
    for (const name of Object.keys(menu)) {
      const key = name.toLowerCase();
      if (!byName.has(key)) {
        const first = menu[name]?.[0];
        byName.set(key, {
          name,
          displayLayout: (first?.displayLayout as "row" | "column") || "column",
        });
      }
    }

    const ordered: MenuCategoryMeta[] = [];
    for (const c of menuCategories) {
      const hit = byName.get(c.name.toLowerCase());
      if (hit) ordered.push(hit);
    }
    for (const meta of byName.values()) {
      if (!ordered.some((o) => o.name.toLowerCase() === meta.name.toLowerCase())) {
        ordered.push(meta);
      }
    }
    return ordered;
  }, [menuCategories, menu]);

  const getItemsForCategory = useCallback(
    (catName: string) => {
      if (menu[catName]?.length) return menu[catName];
      const key = Object.keys(menu).find((k) => k.toLowerCase() === catName.toLowerCase());
      return key ? menu[key] : [];
    },
    [menu]
  );

  const sectionsToShow = useMemo(() => {
    if (selectedCategory === "all") return categoryList;
    return categoryList.filter(
      (c) => c.name.toLowerCase() === selectedCategory.toLowerCase()
    );
  }, [categoryList, selectedCategory]);

  const isClosed = restaurant?.isOpen === false;
  // A laundry closed for the night still takes bookings: the customer picks a pickup time for when it opens.
  const bookable = selectedVertical === "LAUNDRY" && restaurant?.openStatus === "closed";
  const blockOrdering = isClosed && !bookable;
  /** Category and cuisine, without repeating a value that appears in both. */
  const heroTagline = [restaurant?.category, restaurant?.cuisine]
    .map((v) => v?.trim())
    .filter((v, i, all): v is string =>
      !!v && all.findIndex((o) => o?.toLowerCase() === v.toLowerCase()) === i
    )
    .join(" · ");
  const storeCover = resolveMediaUrl(restaurant?.imageUrl);
  const heroBg = storeCover
    ? "#1f2937"
    : storeHeroBackground(selectedVertical, restaurant?.cuisine);
  const displayEmoji = restaurant?.imageEmoji || verticalConfig.defaultEmoji;
  // The dark band behind the store name doesn't reach the status bar, so on a light hero
  // colour (no cover photo) white status icons would disappear.
  const heroTopIsLight = !storeCover && isLightHex(heroBg);

  const deliveryEstimate = useMemo(() => {
    if (
      !restaurant ||
      !hasValidDeliveryCoords(location) ||
      typeof restaurant.latitude !== "number" ||
      typeof restaurant.longitude !== "number"
    ) {
      return null;
    }
    const km = calculateDistance(
      restaurant.latitude,
      restaurant.longitude,
      location!.latitude,
      location!.longitude
    );
    if (isTooFarToDeliver(km)) return { km, fee: null, tooFar: true as const };
    const fee = calculateFoodDeliveryFee(km, serviceFeeConfig.fareRates);
    return { km, fee, tooFar: false as const };
  }, [restaurant, location, serviceFeeConfig.fareRates]);

  const pushToCart = (
    item: MenuItem,
    extras?: { price: number; modifiers: CartModifier[]; quantity?: number }
  ) => {
    if (!restaurant) return;
    addItem({
      restaurantId: restaurant._id,
      restaurantName: restaurant.name,
      minOrderAmount: restaurant.minOrderAmount ?? 0,
      deliveryFee: 0,
      menuItemId: item._id,
      name: item.name,
      price: extras?.price ?? item.price,
      modifiers: extras?.modifiers ?? [],
      category: item.category,
      quantity: extras?.quantity,
    });
  };

  const handleAdd = (item: MenuItem) => {
    if (!restaurant) return;
    if (blockOrdering) {
      showMessage({
        title: restaurant.openLabel || "Closed",
        message:
          restaurant.openStatus === "closed"
            ? `${restaurant.name} is closed right now${
                restaurant.todayHours ? ` (today ${restaurant.todayHours})` : ""
              }. You can browse and come back when they're open.`
            : `${restaurant.name} isn't accepting orders right now. Please check back soon.`,
        type: "info",
      });
      return;
    }

    const proceed = () => {
      if (itemHasModifiers(item)) {
        setCustomizeItem(item);
        return;
      }
      pushToCart(item);
    };

    if (cartRestaurantId && cartRestaurantId !== restaurant._id) {
      showMessage({
        title: `Different ${verticalConfig.storeLabel}`,
        message: `Your cart has items from another ${verticalConfig.storeLabel}. Adding this will replace your cart.`,
        type: "confirm",
        buttons: [
          { text: "Cancel", style: "cancel" },
          {
            text: "Replace cart",
            onPress: proceed,
          },
        ],
      });
      return;
    }
    proceed();
  };

  // A promotion links here with ?item=: show that item once the menu is in. A closed store
  // explains itself instead. The cart check waits until the customer actually adds it.
  const promoItemId = useRef<string | null>(null);
  useEffect(() => {
    if (!itemParam || !restaurant || openedItemParam.current === itemParam) return;
    const item = Object.values(menu)
      .flat()
      .find((m) => m._id === itemParam);
    if (!item) return;
    openedItemParam.current = itemParam;
    if (blockOrdering) {
      handleAdd(item);
      return;
    }
    promoItemId.current = item._id;
    setCustomizeItem(item);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemParam, restaurant, menu, blockOrdering]);

  const goToCart = () => {
    router.push({
      pathname: "/customer/stores/cart",
      params: { vertical: selectedVertical },
    });
  };

  const renderMenuSections = () => {
    if (categoryList.length === 0) {
      return (
        <View style={styles.emptyMenu}>
          <CustomText fontSize={14} color="#828585" style={{ textAlign: "center" }}>
            No items listed yet. Check back soon.
          </CustomText>
        </View>
      );
    }

    return sectionsToShow.map((cat) => {
      const items = getItemsForCategory(cat.name);
      if (!items.length) return null;
      const layout = cat.displayLayout === "row" ? "row" : "column";

      return (
        <View key={`${selectedCategory}-${cat.name}`} style={styles.section}>
          <CustomText fontFamily="Bold" fontSize={18} style={styles.categoryTitle}>
            {sectionTitle(cat.name, selectedVertical)}
          </CustomText>
          {layout === "row" ? (
            <MenuItemsHorizontalRow
              items={items}
              accent={accent}
              isClosed={!!blockOrdering}
              onAdd={handleAdd}
              showRxBadge={selectedVertical === "PHARMACY"}
            />
          ) : (
            <View style={styles.columnList}>
              {items.map((item) => (
                <MenuItemCard
                  key={item._id}
                  item={item}
                  accent={accent}
                  isClosed={!!blockOrdering}
                  layout="column"
                  onAdd={() => handleAdd(item)}
                  showRxBadge={selectedVertical === "PHARMACY"}
                />
              ))}
            </View>
          )}
        </View>
      );
    });
  };

  if (loading || !restaurant) {
    return (
      <View style={[styles.container, styles.center, { paddingTop: insets.top }]}>
        <ActivityIndicator size="large" color={accent} />
        <CustomText fontSize={14} color={DS.color.textMuted} style={{ marginTop: 12 }}>
          Loading {verticalConfig.storeLabel}…
        </CustomText>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar style={heroLight && !heroTopIsLight ? "light" : "dark"} />

      {/* White chrome (status bar + nav + sticky) once scrolled */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.headerBg,
          {
            // Grow with the category tabs so short menus don't get an empty white band.
            height:
              categoryList.length > 0 ? Animated.add(navTop, stickySectionHeight) : navTop,
            opacity: headerBgOpacity,
          },
        ]}
      />

      {/* Nav: back · restaurant name (when scrolled) · cart */}
      <View style={[styles.navOverlay, { paddingTop: insets.top, height: navTop }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.navBtn}>
          <MaterialIcons name="arrow-back-ios" size={20} color="#111827" />
        </TouchableOpacity>

        <Animated.View
          style={[styles.navTitleSlot, { opacity: navTitleOpacity }]}
          pointerEvents="none"
        >
          <CustomText
            fontFamily="Bold"
            fontSize={16}
            numberOfLines={1}
            style={styles.navTitleText}
          >
            {restaurant.name}
          </CustomText>
        </Animated.View>

        <View style={styles.navRight}>
          <TouchableOpacity onPress={goToCart} style={styles.navBtn}>
            <Ionicons name="cart-outline" size={22} color="#111827" />
            {itemCount > 0 ? (
              <View style={[styles.badge, { backgroundColor: accent }]}>
                <CustomText fontFamily="Bold" fontSize={10} style={{ color: "#fff" }}>
                  {itemCount}
                </CustomText>
              </View>
            ) : null}
          </TouchableOpacity>
        </View>
      </View>

      {/* Category row — only after hero image has fully collapsed */}
      {categoryList.length > 0 ? (
        <Animated.View
          pointerEvents={stickyInteractive ? "auto" : "none"}
          style={[
            styles.stickyTabs,
            {
              top: navTop,
              opacity: stickyReveal,
              height: stickySectionHeight,
            },
          ]}
        >
          <MenuCategoryTabs
            categories={categoryList}
            selected={selectedCategory}
            onSelect={setSelectedCategory}
            accent={accent}
            compact
          />
        </Animated.View>
      ) : null}

      <AnimatedGHScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.scroll}
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 16) + (itemCount > 0 ? 72 : 0),
        }}
        showsVerticalScrollIndicator={false}
        nestedScrollEnabled
        directionalLockEnabled
        bounces
      >
        {/* Full-bleed hero: image under status bar, details on image */}
        <Animated.View
          style={[
            styles.heroShell,
            { height: heroHeight, backgroundColor: heroBg },
          ]}
        >
          <Animated.View style={[styles.heroMedia, { opacity: heroImageOpacity }]}>
            {storeCover ? (
              <Image source={{ uri: storeCover }} style={styles.heroCover} resizeMode="cover" />
            ) : (
              <CustomText style={styles.heroEmoji}>{displayEmoji}</CustomText>
            )}
            <View style={styles.heroScrim} />
          </Animated.View>

          <Animated.View
            style={[styles.heroMetaOnImage, { opacity: heroMetaOpacity }]}
            pointerEvents="none"
          >
            <CustomText fontFamily="Bold" fontSize={26} style={styles.heroTitleOnImage} numberOfLines={2}>
              {restaurant.name}
            </CustomText>
            <View style={styles.heroStatusRow}>
              <View style={[styles.statusPill, isClosed && styles.statusPillClosed]}>
                <View style={[styles.statusDot, isClosed && styles.statusDotClosed]} />
                <CustomText fontFamily="SemiBold" fontSize={11} style={styles.statusText}>
                  {isClosed
                    ? restaurant.openLabel || "Closed"
                    : restaurant.todayHours
                      ? `Open · ${restaurant.todayHours}`
                      : "Open"}
                </CustomText>
              </View>
              <CustomText fontSize={13} style={[styles.heroSubtitleOnImage, { marginTop: 0 }]}>
                {[
                  restaurant.rating && restaurant.ratingCount
                    ? `★ ${restaurant.rating.toFixed(1)} (${restaurant.ratingCount})`
                    : null,
                  (restaurant.estimatedPrepMinutes ?? 25) >= 120
                    ? `${formatLongDuration(restaurant.estimatedPrepMinutes ?? 0)} turnaround`
                    : `${restaurant.estimatedPrepMinutes ?? 25} min prep`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </CustomText>
            </View>
            <CustomText fontSize={12} style={styles.heroDeliveryOnImage}>
              {resolvingLocation
                ? "Estimating delivery…"
                : locationError
                  ? "Enable location for delivery estimate"
                  : deliveryEstimate?.tooFar
                    ? "Too far to deliver to your address"
                    : deliveryEstimate
                    ? `${deliveryEstimate.km.toFixed(1)} km · est. ${formatCurrency(deliveryEstimate.fee ?? 0)}`
                    : "Set delivery location"}
            </CustomText>
            {heroTagline ? (
              <CustomText fontSize={12} style={styles.heroTaglineOnImage}>
                {heroTagline}
              </CustomText>
            ) : null}
          </Animated.View>
        </Animated.View>

        <Animated.View style={{ height: pinnedSpacer }} />

        <View style={styles.menuBody}>
          {isClosed ? (
            <View style={styles.closedBanner}>
              <Ionicons name="time-outline" size={18} color="#b45309" />
              <View style={{ flex: 1 }}>
                <CustomText fontFamily="SemiBold" fontSize={14} style={{ color: "#92400e" }}>
                  {restaurant.openLabel || "Closed"}
                </CustomText>
                <CustomText fontSize={12} style={{ color: "#b45309", marginTop: 2 }}>
                  {bookable
                    ? `Book a pickup for when they open${restaurant.todayHours ? ` · today ${restaurant.todayHours}` : ""}.`
                    : restaurant.openStatus === "closed"
                    ? `Browse the menu${
                        restaurant.todayHours ? ` · today ${restaurant.todayHours}` : ""
                      }, ordering opens when they do.`
                    : "Not accepting orders right now."}
                </CustomText>
              </View>
            </View>
          ) : null}

          {deliveryEstimate?.tooFar ? (
            <View style={[styles.closedBanner, styles.tooFarBanner]}>
              <Ionicons name="location-outline" size={18} color="#1565c0" />
              <View style={{ flex: 1 }}>
                <CustomText fontFamily="SemiBold" fontSize={14} style={{ color: "#0b2a4a" }}>
                  Outside this store's delivery area
                </CustomText>
                <CustomText fontSize={12} style={{ color: "#1565c0", marginTop: 2 }}>
                  {tooFarMessage(deliveryEstimate.km)} You can still browse the menu.
                </CustomText>
              </View>
            </View>
          ) : null}

          {selectedVertical === "PHARMACY" && !isClosed ? (
            <PrescriptionPromptCard restaurantId={restaurant._id} style={{ marginBottom: 16 }} />
          ) : null}

          {renderMenuSections()}
        </View>
      </AnimatedGHScrollView>

      {itemCount > 0 && cartRestaurantId === restaurant._id ? (
        <SafeAreaView edges={["bottom"]} style={styles.cartWrap} pointerEvents="box-none">
          <TouchableOpacity
            style={[styles.viewCartBar, { backgroundColor: accent }]}
            onPress={goToCart}
            activeOpacity={0.9}
          >
            <CustomText fontFamily="SemiBold" fontSize={15} style={{ color: "#fff" }}>
              View cart · {itemCount} item{itemCount === 1 ? "" : "s"} · {formatCurrency(cartSubtotal)}
            </CustomText>
          </TouchableOpacity>
        </SafeAreaView>
      ) : null}

      <MenuItemCustomizeModal
        visible={!!customizeItem}
        item={customizeItem}
        accent={accent}
        onClose={() => {
          promoItemId.current = null;
          setCustomizeItem(null);
        }}
        onConfirm={({ modifiers, unitPrice, quantity }) => {
          if (!customizeItem || !restaurant) return;
          const item = customizeItem;
          const add = () => pushToCart(item, { price: unitPrice, modifiers, quantity });
          // Opened from a promotion, so the other-store check in handleAdd hasn't run yet.
          if (promoItemId.current === item._id && cartRestaurantId && cartRestaurantId !== restaurant._id) {
            promoItemId.current = null;
            showMessage({
              title: `Different ${verticalConfig.storeLabel}`,
              message: `Your cart has items from another ${verticalConfig.storeLabel}. Adding this will replace your cart.`,
              type: "confirm",
              buttons: [
                { text: "Cancel", style: "cancel" },
                { text: "Replace cart", onPress: add },
              ],
            });
            return;
          }
          promoItemId.current = null;
          add();
        }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#fff",
  },
  center: {
    justifyContent: "center",
    alignItems: "center",
  },
  headerBg: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 42,
    backgroundColor: "#fff",
  },
  navOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    zIndex: 50,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
  },
  navTitleSlot: {
    flex: 1,
    marginHorizontal: 8,
    alignItems: "center",
    justifyContent: "center",
    minWidth: 0,
  },
  navTitleText: {
    color: "#111827",
    textAlign: "center",
  },
  navBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.94)",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.6)",
  },
  navRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  badge: {
    position: "absolute",
    top: -2,
    right: -2,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  stickyTabs: {
    position: "absolute",
    left: 0,
    right: 0,
    zIndex: 45,
    overflow: "hidden",
    backgroundColor: "#fff",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#e5e7eb",
  },
  scroll: {
    flex: 1,
  },
  heroShell: {
    width: "100%",
    overflow: "hidden",
    justifyContent: "flex-end",
  },
  heroMedia: {
    ...StyleSheet.absoluteFillObject,
  },
  heroCover: {
    width: "100%",
    height: "100%",
  },
  heroEmoji: {
    position: "absolute",
    right: -4,
    top: 48,
    fontSize: 96,
    opacity: 0.88,
  },
  heroScrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "transparent",
    // Stronger gradient at bottom so white text reads on the image
    borderBottomWidth: 0,
  },
  heroMetaOnImage: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingBottom: 20,
    paddingTop: 48,
    backgroundColor: "rgba(0,0,0,0.42)",
  },
  heroTitleOnImage: {
    color: "#fff",
    textShadowColor: "rgba(0,0,0,0.5)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  heroSubtitleOnImage: {
    marginTop: 6,
    color: "rgba(255,255,255,0.95)",
  },
  heroDeliveryOnImage: {
    marginTop: 4,
    color: "rgba(255,255,255,0.92)",
  },
  heroStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 4,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 999,
    backgroundColor: "rgba(22,163,74,0.9)",
  },
  statusPillClosed: {
    backgroundColor: "rgba(180,83,9,0.92)",
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#bbf7d0",
  },
  statusDotClosed: {
    backgroundColor: "#fde68a",
  },
  statusText: {
    color: "#fff",
  },
  heroTaglineOnImage: {
    marginTop: 4,
    color: "rgba(255,255,255,0.88)",
  },
  menuBody: {
    backgroundColor: "#fff",
    minHeight: 200,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    marginTop: -12,
    paddingTop: 4,
  },
  section: {
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  categoryTitle: {
    color: Colors.text,
    paddingTop: 12,
    paddingBottom: 10,
    lineHeight: 22,
  },
  columnList: {},
  emptyMenu: {
    margin: 16,
    padding: 24,
    backgroundColor: "#f9fafb",
    borderRadius: 12,
  },
  tooFarBanner: { backgroundColor: "#e8f4ff", borderColor: "#bfdcfa" },
  closedBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#fef3c7",
    borderColor: "#fde68a",
    borderWidth: 1,
    marginHorizontal: 16,
    marginTop: 12,
    padding: 12,
    borderRadius: 12,
  },
  cartWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
    paddingHorizontal: 16,
  },
  viewCartBar: {
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 6,
  },
});

export default RestaurantMenu;
