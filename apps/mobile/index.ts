// Must stay first: later modules call ES2023 array methods Hermes lacks.
import "./src/lib/arrayPolyfills";
import "react-native-gesture-handler";
import "expo-router/entry";
