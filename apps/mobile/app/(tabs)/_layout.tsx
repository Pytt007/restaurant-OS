import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import React from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../../src/lib/auth-context";
import {
  canReadDashboardTab,
  canReadInboxTab,
  canReadLiveFloorTab,
  canReadReservationsTab,
} from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import { ROS_FONTS } from "../../src/theme/tokens";

export default function TabsLayout() {
  const { activeRestaurant } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const insets = useSafeAreaInsets();
  const isEn = locale === "en";
  const bottomInset = Math.max(insets.bottom, 10);

  const perms = activeRestaurant?.permissions ?? [];
  const isOwner = Boolean(activeRestaurant?.isPrimaryOwner);
  const hasVenue = Boolean(activeRestaurant);

  const showDashboard = !hasVenue || canReadDashboardTab(perms, isOwner);
  const showReservations = hasVenue && canReadReservationsTab(perms, isOwner);
  const showFloor = hasVenue && canReadLiveFloorTab(perms, isOwner);
  const showInbox = hasVenue && canReadInboxTab(perms, isOwner);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: tokens.brandGold,
        tabBarInactiveTintColor: tokens.shellMuted,
        tabBarAllowFontScaling: false,
        tabBarStyle: {
          backgroundColor: tokens.shellBg,
          borderTopColor: tokens.shellBorder,
          minHeight: 58 + bottomInset,
          paddingBottom: bottomInset,
          paddingTop: 6,
        },
        tabBarLabelStyle: {
          fontFamily: ROS_FONTS.bold,
          fontSize: 11,
          lineHeight: 14,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          ...(showDashboard ? {} : { href: null }),
          title: "Service",
          tabBarIcon: ({ color, size }) => (
            <Ionicons
              name="pulse-outline"
              size={size}
              color={typeof color === "string" ? color : tokens.shellMuted}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="reservations"
        options={{
          ...(showReservations ? {} : { href: null }),
          title: isEn ? "Bookings" : "Réservations",
          tabBarIcon: ({ color, size }) => (
            <Ionicons
              name="calendar-outline"
              size={size}
              color={typeof color === "string" ? color : tokens.shellMuted}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="floor"
        options={{
          ...(showFloor ? {} : { href: null }),
          title: isEn ? "Floor" : "Salle",
          tabBarIcon: ({ color, size }) => (
            <Ionicons
              name="grid-outline"
              size={size}
              color={typeof color === "string" ? color : tokens.shellMuted}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="inbox"
        options={{
          ...(showInbox ? {} : { href: null }),
          title: isEn ? "AI & Reviews" : "IA & Avis",
          tabBarIcon: ({ color, size }) => (
            <Ionicons
              name="chatbubbles-outline"
              size={size}
              color={typeof color === "string" ? color : tokens.shellMuted}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: isEn ? "Account" : "Compte",
          tabBarIcon: ({ color, size }) => (
            <Ionicons
              name="storefront-outline"
              size={size}
              color={typeof color === "string" ? color : tokens.shellMuted}
            />
          ),
        }}
      />
    </Tabs>
  );
}
