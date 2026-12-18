import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { ROS_RADIUS, ROS_SPACING, ROS_TOKENS } from "../theme/tokens";

export function EmptyState({
  icon = "calendar-clear-outline",
  title,
  description,
}: {
  icon?: keyof typeof Ionicons.glyphMap;
  title: string;
  description: string;
}) {
  return (
    <View style={styles.container}>
      <Ionicons name={icon} size={28} color={ROS_TOKENS.textMuted} />
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.description}>{description}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: ROS_TOKENS.surface,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
    borderRadius: ROS_RADIUS.lg,
    padding: ROS_SPACING.xl,
    alignItems: "center",
    gap: 6,
  },
  title: {
    fontSize: 15,
    fontWeight: "700",
    color: ROS_TOKENS.ink,
    marginTop: 4,
    textAlign: "center",
  },
  description: {
    fontSize: 13,
    color: ROS_TOKENS.textMuted,
    textAlign: "center",
    lineHeight: 19,
  },
});
