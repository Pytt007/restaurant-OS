import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useMobilePreferences } from "../theme/preferences-context";
import { ROS_FONTS, ROS_RADIUS, ROS_SPACING } from "../theme/tokens";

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
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
        style={[styles.value, { color: accentColor ?? tokens.ink }]}
      >
        {value}
      </Text>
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
    fontFamily: ROS_FONTS.semibold,
    fontSize: 12,
    marginBottom: 4,
  },
  value: {
    fontFamily: ROS_FONTS.extrabold,
    fontSize: 22,
  },
  hint: {
    fontFamily: ROS_FONTS.regular,
    fontSize: 11,
    marginTop: 2,
  },
});
