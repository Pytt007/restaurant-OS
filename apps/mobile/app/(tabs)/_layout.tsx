import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import React from "react";
import { useMobilePreferences } from "../../src/theme/preferences-context";

export default function TabsLayout() {
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: tokens.brandGold,
        tabBarInactiveTintColor: tokens.shellMuted,
        tabBarStyle: {
          backgroundColor: tokens.shellBg,
          borderTopColor: tokens.shellBorder,
          height: 68,
          paddingBottom: 10,
          paddingTop: 6,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          lineHeight: 14,
          fontWeight: "700",
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: isEn ? "Service" : "Service",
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
