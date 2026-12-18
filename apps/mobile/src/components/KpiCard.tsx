import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { ROS_RADIUS, ROS_SPACING, ROS_TOKENS } from "../theme/tokens";

export function KpiCard({
  label,
  value,
  hint,
  accentColor,
}: {
  label: string;
  value: string | number;
  hint?: string;
  accentColor?: string;
}) {
  return (
    <View style={styles.card}>
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.value, accentColor ? { color: accentColor } : null]}>{value}</Text>
      {hint ? (
        <Text style={styles.hint} numberOfLines={1}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    minWidth: "46%",
    backgroundColor: ROS_TOKENS.surface,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
    borderRadius: ROS_RADIUS.md,
    padding: ROS_SPACING.md,
  },
  label: {
    fontSize: 12,
    fontWeight: "600",
    color: ROS_TOKENS.textMuted,
    marginBottom: 4,
  },
  value: {
    fontSize: 22,
    fontWeight: "800",
    color: ROS_TOKENS.ink,
  },
  hint: {
    fontSize: 11,
    color: ROS_TOKENS.textMuted,
    marginTop: 2,
  },
});
