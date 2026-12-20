import { Component, type ReactNode } from "react";
import { AppRegistry, Button, Platform, ScrollView, Text } from "react-native";
import { channel, createdAt, readLogEntriesAsync } from "expo-updates";
import { File, Paths } from "expo-file-system";
import { hide } from "expo-splash-screen";
import { latestPreviewFailure } from "./lib/previewFailure";

type State = { checking: boolean; message?: string; timestamp?: number };

function dismissalFile() {
  return new File(Paths.cache, "preview-dismissed-crash.txt");
}

async function checkPreviousLaunch(): Promise<State> {
  const file = dismissalFile();
  const dismissed = file.exists ? Number(await file.text()) || 0 : 0;
  // Let a newly delivered fix launch without replaying the previous version's crash.
  const cutoff = Math.max(dismissed, createdAt?.getTime() ?? 0);
  const failure = latestPreviewFailure(await readLogEntriesAsync(86_400_000), cutoff);
  return failure
    ? { checking: false, message: failure.message, timestamp: failure.timestamp }
    : { checking: false };
}

// Mount outside the router so a route import or render failure can be shown
// even if the app's providers never started. Keep diagnostics on the device.
class PreviewRecovery extends Component<{ children?: ReactNode }, State> {
  override state: State = { checking: true };
  private timer?: ReturnType<typeof setTimeout>;

  static getDerivedStateFromError(error: unknown): State {
    return {
      checking: false,
      message: error instanceof Error ? error.stack || error.message : String(error),
    };
  }

  override componentDidMount() {
    const finish = (result: State) => {
      clearTimeout(this.timer);
      this.setState((current) => (current.checking ? result : null));
    };
    this.timer = setTimeout(() => finish({ checking: false }), 1500);
    void checkPreviousLaunch().then(finish, () => finish({ checking: false }));
  }

  override componentWillUnmount() {
    clearTimeout(this.timer);
  }

  override componentDidUpdate() {
    if (this.state.message) hide();
  }

  private retry = () => {
    if (this.state.timestamp) {
      try {
        dismissalFile().write(String(this.state.timestamp));
      } catch {
        // A cache failure must never block opening the app.
      }
    }
    this.setState({ message: undefined, timestamp: undefined });
  };

  override render() {
    const { checking, message, timestamp } = this.state;
    if (checking) return null;
    if (!message) return this.props.children;
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: "#fff" }}
        contentContainerStyle={{ padding: 24, paddingVertical: 80 }}
      >
        <Text style={{ fontSize: 23, fontWeight: "600", color: "#161616" }}>
          {timestamp ? "Preview closed unexpectedly" : "Preview could not open"}
        </Text>
        <Text style={{ color: "#444", marginVertical: 16 }}>
          This report stays on your iPhone. Check for private details before sharing.
        </Text>
        <Button title={timestamp ? "Open Preview" : "Try again"} onPress={this.retry} />
        <Text
          selectable
          style={{ marginTop: 20, fontFamily: "Menlo", color: "#222", fontSize: 13 }}
        >
          {message.slice(0, 4000)}
        </Text>
      </ScrollView>
    );
  }
}

if (Platform.OS === "ios" && channel === "preview") {
  AppRegistry.setWrapperComponentProvider(() => PreviewRecovery);
}
