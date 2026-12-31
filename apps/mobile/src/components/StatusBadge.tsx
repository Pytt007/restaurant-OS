import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { ROS_FONTS, ROS_RADIUS, ROS_SPACING } from "../theme/tokens";

export function StatusBadge({
  label,
  color,
  bgColor,
  borderColor,
}: {
  label: string;
  color: string;
  bgColor: string;
  borderColor: string;
}) {
  return (
    <View style={[styles.badge, { backgroundColor: bgColor, borderColor }]}>
      <Text style={[styles.text, { color }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    borderWidth: 1,
    borderRadius: ROS_RADIUS.pill,
    paddingHorizontal: ROS_SPACING.sm + 2,
    paddingVertical: 3,
    alignSelf: "flex-start",
  },
  text: {
    fontFamily: ROS_FONTS.bold,
    fontSize: 12,
  },
});
