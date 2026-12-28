import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { addDaysToIsoDate, formatReadableDateFr } from "../lib/reservation-helpers";
import { useMobilePreferences } from "../theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING } from "../theme/tokens";

export function DateBar({
  date,
  todayDate,
  onChangeDate,
}: {
  date: string;
  todayDate: string;
  onChangeDate: (nextDate: string) => void;
}) {
  const { tokens, locale } = useMobilePreferences();
  const isToday = date === todayDate;
  const isEn = locale === "en";

  return (
    <View
      style={[
        styles.row,
        { backgroundColor: tokens.surface, borderColor: tokens.border },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={isEn ? "Previous day" : "Jour précédent"}
        onPress={() => onChangeDate(addDaysToIsoDate(date, -1))}
        style={[styles.navBtn, { backgroundColor: tokens.surfaceSubtle }]}
      >
        <Ionicons name="chevron-back" size={18} color={tokens.ink} />
      </Pressable>

      <Pressable
        accessibilityRole="button"
        onPress={() => onChangeDate(todayDate)}
        style={styles.centerBtn}
      >
        <Ionicons name="calendar-outline" size={15} color={tokens.brandPrimary} />
        <Text style={[styles.dateText, { color: tokens.ink }]}>
          {formatReadableDateFr(date, locale)}
        </Text>
        {!isToday ? (
          <Text
            style={[
              styles.todayChip,
              { color: tokens.brandPrimary, backgroundColor: tokens.brandCream },
            ]}
          >
            {isEn ? "Today" : "Aujourd'hui"}
          </Text>
        ) : null}
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={isEn ? "Next day" : "Jour suivant"}
        onPress={() => onChangeDate(addDaysToIsoDate(date, 1))}
        style={[styles.navBtn, { backgroundColor: tokens.surfaceSubtle }]}
      >
        <Ionicons name="chevron-forward" size={18} color={tokens.ink} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: ROS_SPACING.sm,
    borderWidth: 1,
    borderRadius: ROS_RADIUS.md,
    padding: 4,
  },
  navBtn: {
    width: 40,
    height: 40,
    borderRadius: ROS_RADIUS.sm,
    alignItems: "center",
    justifyContent: "center",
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
    textTransform: "capitalize",
  },
  todayChip: {
    fontSize: 11,
    fontWeight: "700",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: ROS_RADIUS.pill,
  },
});
