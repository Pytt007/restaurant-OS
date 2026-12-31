import { useFonts } from "expo-font";
import { Stack, useRouter, useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import fontRegular from "../assets/fonts/plus-jakarta-sans-400.ttf";
import fontMedium from "../assets/fonts/plus-jakarta-sans-500.ttf";
import fontSemiBold from "../assets/fonts/plus-jakarta-sans-600.ttf";
import fontBold from "../assets/fonts/plus-jakarta-sans-700.ttf";
import fontExtraBold from "../assets/fonts/plus-jakarta-sans-800.ttf";
import { BrandLogo } from "../src/components/BrandLogo";
import { AuthProvider, useAuth } from "../src/lib/auth-context";
import {
  MobilePreferencesProvider,
  useMobilePreferences,
} from "../src/theme/preferences-context";
import { ROS_FONTS, ROS_LIGHT_TOKENS } from "../src/theme/tokens";

function RootNavigator() {
  const { status } = useAuth();
  const { tokens } = useMobilePreferences();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (status === "booting") return;
    const inAuthGroup = segments[0] === "(auth)";
    const isAuthenticated = status === "authenticated";

    if (!isAuthenticated && !inAuthGroup) {
      router.replace("/(auth)/login");
    } else if (isAuthenticated && inAuthGroup) {
      router.replace("/(tabs)");
    }
  }, [status, segments, router]);

  if (status === "booting") {
    return (
      <View style={[styles.splash, { backgroundColor: tokens.shellBg }]}>
        <BrandLogo tone="light" height={34} />
        <ActivityIndicator size="large" color={tokens.brandGold} />
      </View>
    );
  }

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: tokens.bg },
      }}
    >
      <Stack.Screen name="(auth)/login" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="reservations/new" />
      <Stack.Screen name="reservations/[id]" />
      <Stack.Screen name="scanner" />
      <Stack.Screen name="menu-86" />
      <Stack.Screen name="group" />
    </Stack>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    [ROS_FONTS.regular]: fontRegular,
    [ROS_FONTS.medium]: fontMedium,
    [ROS_FONTS.semibold]: fontSemiBold,
    [ROS_FONTS.bold]: fontBold,
    [ROS_FONTS.extrabold]: fontExtraBold,
  });

  if (!fontsLoaded && !fontError) {
    return (
      <View style={[styles.splash, { backgroundColor: ROS_LIGHT_TOKENS.shellBg }]}>
        <BrandLogo tone="light" height={34} />
        <ActivityIndicator size="large" color={ROS_LIGHT_TOKENS.brandGold} />
      </View>
    );
  }

  return (
    <SafeAreaProvider>
      <MobilePreferencesProvider>
        <AuthProvider>
          <StatusBar style="light" />
          <RootNavigator />
        </AuthProvider>
      </MobilePreferencesProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  splash: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 18,
  },
});
