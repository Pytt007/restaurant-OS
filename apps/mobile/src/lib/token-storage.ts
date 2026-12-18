import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

export const AUTH_TOKEN_STORAGE_KEY = "ros_staff_bearer_token";
export const API_URL_STORAGE_KEY = "ros_staff_api_base_url";

export interface SecureStorageAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const memoryFallback = new Map<string, string>();

function getWebStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // ignore
  }
  return null;
}

export const mobileSecureStorage: SecureStorageAdapter = {
  async getItem(key: string): Promise<string | null> {
    if (Platform.OS === "web") {
      const store = getWebStorage();
      return store ? store.getItem(key) : (memoryFallback.get(key) ?? null);
    }
    return SecureStore.getItemAsync(key);
  },

  async setItem(key: string, value: string): Promise<void> {
    if (Platform.OS === "web") {
      const store = getWebStorage();
      if (store) {
        store.setItem(key, value);
      } else {
        memoryFallback.set(key, value);
      }
      return;
    }
    await SecureStore.setItemAsync(key, value);
  },

  async removeItem(key: string): Promise<void> {
    if (Platform.OS === "web") {
      const store = getWebStorage();
      if (store) {
        store.removeItem(key);
      } else {
        memoryFallback.delete(key);
      }
      return;
    }
    await SecureStore.deleteItemAsync(key);
  },
};
