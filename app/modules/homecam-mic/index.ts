// Microphone PCM stream (Android). On other platforms `Mic` is null.
import { Platform } from 'react-native';
import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

type MicModule = {
  isAvailable(): boolean;
  start(sampleRate: number): number;
  stop(): void;
  addListener(event: 'onAudio', fn: (e: { data: string; rate: number }) => void): EventSubscription;
  addListener(event: 'onMicError', fn: (e: { message: string }) => void): EventSubscription;
};

export const Mic: MicModule | null = Platform.OS === 'android' ? requireOptionalNativeModule<MicModule>('HomeCamMic') : null;
