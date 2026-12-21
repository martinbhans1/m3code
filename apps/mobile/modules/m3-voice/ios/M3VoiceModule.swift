import AVFoundation
import ExpoModulesCore

public class M3VoiceModule: Module {
  public func definition() -> ModuleDefinition {
    Name("M3Voice")

    // WebRTC owns activation and deactivation. Keep connected headsets
    // selected and use the loudspeaker when there is no external route.
    AsyncFunction("routeCall") {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(
        .playAndRecord,
        mode: .voiceChat,
        options: [.allowBluetooth, .defaultToSpeaker]
      )
    }
  }
}
