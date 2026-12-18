import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { ROS_SPACING, ROS_TOKENS } from "../theme/tokens";

export function ScreenHeader({
  title,
  subtitle,
  rightSlot,
}: {
  title: string;
  subtitle?: string;
  rightSlot?: React.ReactNode;
}) {
  return (
    <View style={styles.container}>
      <View style={styles.left}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {rightSlot ? <View style={styles.right}>{rightSlot}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: ROS_TOKENS.shellBg,
    paddingHorizontal: ROS_SPACING.lg,
    paddingTop: ROS_SPACING.md,
    paddingBottom: ROS_SPACING.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: ROS_SPACING.md,
  },
  left: {
    flex: 1,
  },
  title: {
    fontSize: 20,
    fontWeight: "800",
    color: ROS_TOKENS.onPrimary,
  },
  subtitle: {
    fontSize: 13,
    color: ROS_TOKENS.shellMuted,
    marginTop: 2,
  },
  right: {
    alignItems: "flex-end",
  },
});
