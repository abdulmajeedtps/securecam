// Expo app configuration. EXPO_TV=1 builds for Android TV / Apple TV (the build script sets it).
const isTV = process.env.EXPO_TV === '1' || process.env.EXPO_TV === 'true';

module.exports = {
  expo: {
    name: 'HomeCam',
    slug: 'homecam',
    version: '1.0.0',
    orientation: 'default',
    icon: './assets/icon.png',
    userInterfaceStyle: 'dark',
    backgroundColor: '#000000',
    splash: { image: './assets/splash.png', resizeMode: 'contain', backgroundColor: '#12232E' },
    ios: {
      bundleIdentifier: 'com.homecam.app',
      supportsTablet: true,
      infoPlist: {
        // Cameras and the home server use plain http on the local network.
        NSAppTransportSecurity: { NSAllowsArbitraryLoads: true, NSAllowsLocalNetworking: true },
        NSLocalNetworkUsageDescription: 'HomeCam connects to cameras and recorders on your network.',
        NSMicrophoneUsageDescription: 'HomeCam uses the microphone to talk through cameras with a speaker.',
      },
    },
    android: {
      package: 'com.homecam.app',
      adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor: '#12232E' },
      permissions: ['INTERNET', 'RECORD_AUDIO'],
    },
    web: { favicon: './assets/favicon.png', name: 'HomeCam', shortName: 'HomeCam', themeColor: '#12232E', backgroundColor: '#000000', display: 'standalone' },
    plugins: [
      ['@react-native-tvos/config-tv', {
        isTV,
        androidTVBanner: './assets/tv-banner.png',
        appleTVImages: {
          iconSmall: './assets/tv-icon-small.png',
          iconSmall2x: './assets/tv-icon-small2x.png',
          icon: './assets/tv-icon.png',
          topShelf: './assets/tv-topshelf.png',
          topShelf2x: './assets/tv-topshelf2x.png',
          topShelfWide: './assets/tv-topshelf-wide.png',
          topShelfWide2x: './assets/tv-topshelf-wide2x.png',
        },
      }],
      'react-native-vlc-media-player',
      ['expo-audio', { microphonePermission: 'HomeCam uses the microphone to talk through cameras with a speaker.' }],
      // minSdk 26 (Android 8.0+): required by the VLC player library.
      ['expo-build-properties', { android: { usesCleartextTraffic: true, minSdkVersion: 26 } }],
    ],
    extra: { isTV },
  },
};
