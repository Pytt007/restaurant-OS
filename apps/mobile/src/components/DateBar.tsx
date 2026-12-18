import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { addDaysToIsoDate, formatReadableDateFr } from "../lib/reservation-helpers";
import { ROS_RADIUS, ROS_SPACING, ROS_TOKENS } from "../theme/tokens";

export function DateBar({
  date,
  todayDate,
  onChangeDate,
}: {
  date: string;
  todayDate: string;
  onChangeDate: (nextDate: string) => void;
}) {
  const isToday = date === todayDate;

  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Jour précédent"
        onPress={() => onChangeDate(addDaysToIsoDate(date, -1))}
        style={styles.navBtn}
      >
        <Ionicons name="chevron-back" size={18} color={ROS_TOKENS.ink} />
      </Pressable>

      <Pressable
        accessibilityRole="button"
        onPress={() => onChangeDate(todayDate)}
        style={styles.centerBtn}
      >
        <Ionicons name="calendar-outline" size={15} color={ROS_TOKENS.brandPrimary} />
        <Text style={styles.dateText}>{formatReadableDateFr(date)}</Text>
        {!isToday ? <Text style={styles.todayChip}>Aujourd&apos;hui</Text> : null}
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Jour suivant"
        onPress={() => onChangeDate(addDaysToIsoDate(date, 1))}
        style={styles.navBtn}
      >
        <Ionicons name="chevron-forward" size={18} color={ROS_TOKENS.ink} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: ROS_SPACING.sm,
    backgroundColor: ROS_TOKENS.surface,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
    borderRadius: ROS_RADIUS.md,
    padding: 4,
  },
  navBtn: {
    width: 40,
    height: 40,
    borderRadius: ROS_RADIUS.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: ROS_TOKENS.surfaceSubtle,
  },
  centerBtn: {
    flex: 1,
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: ROS_SPACING.sm,
  },
  dateText: {
    fontSize: 14,
    fontWeight: "700",
    color: ROS_TOKENS.ink,
    textTransform: "capitalize",
  },
  todayChip: {
    fontSize: 11,
    fontWeight: "700",
    color: ROS_TOKENS.brandPrimary,
    backgroundColor: ROS_TOKENS.brandCream,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: ROS_RADIUS.pill,
  },
});
