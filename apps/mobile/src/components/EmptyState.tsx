import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useMobilePreferences } from "../theme/preferences-context";
import { ROS_FONTS, ROS_RADIUS, ROS_SPACING } from "../theme/tokens";

export function EmptyState({
  icon = "calendar-clear-outline",
  title,
  description,
}: {
  icon?: keyof typeof Ionicons.glyphMap;
  title: string;
  description: string;
}) {
  const { tokens } = useMobilePreferences();

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: tokens.surface, borderColor: tokens.border },
      ]}
    >
      <Ionicons name={icon} size={28} color={tokens.textMuted} />
      <Text style={[styles.title, { color: tokens.ink }]}>{title}</Text>
      <Text style={[styles.description, { color: tokens.textMuted }]}>{description}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
    borderRadius: ROS_RADIUS.lg,
    padding: ROS_SPACING.xl,
    alignItems: "center",
    gap: 6,
  },
  title: {
    fontFamily: ROS_FONTS.bold,
    fontSize: 15,
    marginTop: 4,
    textAlign: "center",
  },
  description: {
    fontFamily: ROS_FONTS.regular,
    fontSize: 13,
    textAlign: "center",
    lineHeight: 19,
  },
});
