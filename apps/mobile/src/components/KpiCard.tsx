import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useMobilePreferences } from "../theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING } from "../theme/tokens";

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
  const { tokens } = useMobilePreferences();

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: tokens.surface, borderColor: tokens.border },
      ]}
    >
      <Text style={[styles.label, { color: tokens.textMuted }]} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.value, { color: accentColor ?? tokens.ink }]}>{value}</Text>
      {hint ? (
        <Text style={[styles.hint, { color: tokens.textMuted }]} numberOfLines={1}>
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
    borderWidth: 1,
    borderRadius: ROS_RADIUS.md,
    padding: ROS_SPACING.md,
  },
  label: {
    fontSize: 12,
    fontWeight: "600",
    marginBottom: 4,
  },
  value: {
    fontSize: 22,
    fontWeight: "800",
  },
  hint: {
    fontSize: 11,
    marginTop: 2,
  },
});
