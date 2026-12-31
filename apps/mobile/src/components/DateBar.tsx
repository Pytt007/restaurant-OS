import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { addDaysToIsoDate, formatReadableDateFr } from "../lib/reservation-helpers";
import { useMobilePreferences } from "../theme/preferences-context";
import { ROS_FONTS, ROS_RADIUS, ROS_SPACING } from "../theme/tokens";
import { AppPressable } from "./AppPressable";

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
      <AppPressable
        accessibilityRole="button"
        accessibilityLabel={isEn ? "Previous day" : "Jour précédent"}
        onPress={() => onChangeDate(addDaysToIsoDate(date, -1))}
        style={[styles.navBtn, { backgroundColor: tokens.surfaceSubtle }]}
      >
        <Ionicons name="chevron-back" size={18} color={tokens.ink} />
      </AppPressable>

      <AppPressable
        accessibilityRole="button"
        accessibilityLabel={
          isEn
            ? `Selected date ${formatReadableDateFr(date, locale)}. Tap for today.`
            : `Date sélectionnée ${formatReadableDateFr(date, locale)}. Toucher pour revenir à aujourd'hui.`
        }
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
      </AppPressable>

      <AppPressable
        accessibilityRole="button"
        accessibilityLabel={isEn ? "Next day" : "Jour suivant"}
        onPress={() => onChangeDate(addDaysToIsoDate(date, 1))}
        style={[styles.navBtn, { backgroundColor: tokens.surfaceSubtle }]}
      >
        <Ionicons name="chevron-forward" size={18} color={tokens.ink} />
      </AppPressable>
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
    width: 44,
    height: 44,
    borderRadius: ROS_RADIUS.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  centerBtn: {
    flex: 1,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: ROS_SPACING.sm,
  },
  dateText: {
    fontFamily: ROS_FONTS.bold,
    fontSize: 14,
    textTransform: "capitalize",
  },
  todayChip: {
    fontFamily: ROS_FONTS.bold,
    fontSize: 11,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: ROS_RADIUS.pill,
  },
});
