import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.madhyamikfocus.app',
  appName: 'StudyOrbit',
  webDir: 'dist',
  backgroundColor: '#f7f8fa',
  android: {
    allowMixedContent: false,
    backgroundColor: '#f7f8fa',
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'css',
      initialViewportFitValueHint: 'cover',
      style: 'LIGHT',
      hidden: false,
    },
    SocialLogin: {
      providers: {
        google: true,
        facebook: false,
        apple: false,
        twitter: false,
      },
    },
  },
};

export default config;
