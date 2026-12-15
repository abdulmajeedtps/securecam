import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import type { AppSettings } from './types';

export async function load<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function save(key: string, value: unknown) {
  await AsyncStorage.setItem(key, JSON.stringify(value));
}

/** Web always talks to the server that serves it; apps default to direct-to-camera. */
export function defaultSettings(): AppSettings {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    return { mode: 'server', serverUrl: window.location.origin, accessKey: '' };
  }
  return { mode: 'direct', serverUrl: '', accessKey: '' };
}

export async function loadSettings(): Promise<AppSettings> {
  const s = { ...defaultSettings(), ...(await load<Partial<AppSettings>>('settings', {})) };
  if (Platform.OS === 'web') s.mode = 'server';
  return s;
}
