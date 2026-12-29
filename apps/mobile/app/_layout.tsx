import { Stack, useRouter, useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { BrandLogo } from "../src/components/BrandLogo";
import { AuthProvider, useAuth } from "../src/lib/auth-context";
import {
  MobilePreferencesProvider,
  useMobilePreferences,
} from "../src/theme/preferences-context";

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
