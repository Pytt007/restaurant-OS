import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import React from "react";
import { ROS_TOKENS } from "../../src/theme/tokens";

export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: ROS_TOKENS.brandGold,
        tabBarInactiveTintColor: ROS_TOKENS.shellMuted,
        tabBarStyle: {
          backgroundColor: ROS_TOKENS.shellBg,
          borderTopColor: ROS_TOKENS.shellBorder,
          height: 62,
          paddingBottom: 8,
          paddingTop: 6,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: "700",
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Service",
          tabBarIcon: ({ color, size }) => (
            <Ionicons
              name="pulse-outline"
              size={size}
              color={typeof color === "string" ? color : ROS_TOKENS.shellMuted}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="reservations"
        options={{
          title: "Réservations",
          tabBarIcon: ({ color, size }) => (
            <Ionicons
              name="calendar-outline"
              size={size}
              color={typeof color === "string" ? color : ROS_TOKENS.shellMuted}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="floor"
        options={{
          title: "Salle",
          tabBarIcon: ({ color, size }) => (
            <Ionicons
              name="grid-outline"
              size={size}
              color={typeof color === "string" ? color : ROS_TOKENS.shellMuted}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: "Établissement",
          tabBarIcon: ({ color, size }) => (
            <Ionicons
              name="storefront-outline"
              size={size}
              color={typeof color === "string" ? color : ROS_TOKENS.shellMuted}
            />
          ),
        }}
      />
    </Tabs>
  );
}
