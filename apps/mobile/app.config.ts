import type { ExpoConfig } from "expo/config";

import { loadRepoEnv } from "../../scripts/lib/public-config.ts";

type AppVariant = "development" | "preview" | "production";

const repoEnv = loadRepoEnv();
Object.assign(process.env, repoEnv);

const APP_VARIANT = resolveAppVariant(repoEnv.APP_VARIANT);

// EAS project this fork builds under (@martinbrandvoll/m3code), not upstream's.
const EAS_PROJECT_ID = "f9e28768-9368-48b0-968e-bfa08a7f948b";

const VARIANT_CONFIG: Record<
  AppVariant,
  {
    readonly appName: string;
    readonly scheme: string;
    readonly iosIcon: string;
    readonly iosBundleIdentifier: string;
    readonly androidPackage: string;
  }
> = {
  development: {
    appName: "M3 Code Dev",
    scheme: "t3code-dev",
    iosIcon: "./assets/icon-composer-dev.icon",
    iosBundleIdentifier: "no.leep.m3code.dev",
    androidPackage: "no.leep.m3code.dev",
  },
  preview: {
    appName: "M3 Code Preview",
    scheme: "t3code-preview",
    iosIcon: "./assets/icon-composer-prod.icon",
    iosBundleIdentifier: "no.leep.m3code.preview",
    androidPackage: "no.leep.m3code.preview",
  },
  production: {
    appName: "M3 Code",
    scheme: "t3code",
    iosIcon: "./assets/icon-composer-prod.icon",
    iosBundleIdentifier: "no.leep.m3code",
    androidPackage: "no.leep.m3code",
  },
};

function resolveAppVariant(value: string | undefined): AppVariant {
  switch (value) {
    case "development":
    case "preview":
    case "production":
      return value;
    default:
      return "production";
  }
}

const variant = VARIANT_CONFIG[APP_VARIANT];

const config: ExpoConfig = {
  name: variant.appName,
  slug: "m3code",
  platforms: ["ios", "android"],
  scheme: variant.scheme,
  version: APP_VARIANT === "preview" ? "0.1.2" : "0.1.0",
  runtimeVersion: {
    policy: process.env.MOBILE_VERSION_POLICY ?? "appVersion",
  },
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  updates: {
    enabled: true,
    url: `https://u.expo.dev/${EAS_PROJECT_ID}`,
    checkAutomatically: "ON_LOAD",
    fallbackToCacheTimeout: 0,
  },
  ios: {
    icon: variant.iosIcon,
    supportsTablet: true,
    bundleIdentifier: variant.iosBundleIdentifier,
    ...(process.env.MOBILE_BUILD_NUMBER ? { buildNumber: process.env.MOBILE_BUILD_NUMBER } : {}),
    infoPlist: {
      NSMicrophoneUsageDescription: "Talk hands-free to your M3 Code orchestrator.",
      UIBackgroundModes: ["audio"],
      NSAppTransportSecurity: {
        NSAllowsArbitraryLoads: true,
      },
      NSLocalNetworkUsageDescription:
        "Allow M3 Code to connect to M3 Code servers on your local network or tailnet.",
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    icon: "./assets/icon.png",
    package: variant.androidPackage,
    adaptiveIcon: {
      backgroundColor: "#E6F4FE",
      foregroundImage: "./assets/android-icon-foreground.png",
      backgroundImage: "./assets/android-icon-background.png",
      monochromeImage: "./assets/android-icon-monochrome.png",
    },
    predictiveBackGestureEnabled: false,
  },
  web: {
    favicon: "./assets/favicon.png",
  },
  plugins: [
    "expo-router",
    "expo-font",
    "expo-secure-store",
    ["@clerk/expo", { theme: "./clerk-theme.json" }],
    "expo-web-browser",
    [
      "expo-camera",
      {
        cameraPermission: "Allow M3 Code to access your camera so you can scan pairing QR codes.",
        barcodeScannerEnabled: true,
      },
    ],
    [
      "expo-splash-screen",
      {
        image: "./assets/splash-icon.png",
        resizeMode: "contain",
        backgroundColor: "#ffffff",
        imageWidth: 220,
        dark: {
          image: "./assets/splash-icon.png",
          backgroundColor: "#0a0a0a",
        },
      },
    ],
    [
      "expo-build-properties",
      {
        ios: {
          deploymentTarget: "18.0",
          // AppCheckCore imports these Objective-C pods from Swift in static builds.
          extraPods: [
            { name: "GoogleUtilities", modular_headers: true },
            { name: "RecaptchaInterop", modular_headers: true },
          ],
        },
      },
    ],
    [
      "expo-widgets",
      {
        bundleIdentifier: `${variant.iosBundleIdentifier}.widgets`,
        groupIdentifier: `group.${variant.iosBundleIdentifier}`,
        enablePushNotifications: true,
        widgets: [
          {
            name: "AgentActivity",
            displayName: "Agent Activity",
            description: "Shows the current state of active M3 Code agents.",
            supportedFamilies: ["systemSmall", "systemMedium", "accessoryRectangular"],
          },
        ],
      },
    ],
    "./plugins/withAndroidCleartextTraffic.cjs",
  ],
  extra: {
    appVariant: APP_VARIANT,
    build: {
      revision: process.env.MOBILE_BUILD_REVISION ?? process.env.EAS_BUILD_GIT_COMMIT_HASH ?? null,
      builtAt: process.env.MOBILE_BUILD_TIME ?? null,
      distribution: process.env.MOBILE_DISTRIBUTION ?? null,
    },
    connection: {
      defaultHost:
        repoEnv.T3CODE_MOBILE_DEFAULT_HOST ?? "https://desktop-gopkobh.tail0343db.ts.net",
    },
    relay: {
      url: repoEnv.T3CODE_RELAY_URL ?? null,
    },
    clerk: {
      publishableKey: repoEnv.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY ?? null,
      jwtTemplate: repoEnv.EXPO_PUBLIC_CLERK_JWT_TEMPLATE ?? null,
    },
    observability: {
      tracesUrl: repoEnv.EXPO_PUBLIC_OTLP_TRACES_URL ?? "https://api.axiom.co/v1/traces",
      tracesDataset: repoEnv.EXPO_PUBLIC_OTLP_TRACES_DATASET ?? null,
      tracesToken: repoEnv.EXPO_PUBLIC_OTLP_TRACES_TOKEN ?? null,
    },
    eas: {
      projectId: EAS_PROJECT_ID,
    },
  },
  owner: "martinbrandvoll",
};

export default config;
