import AppKit
import CoreKit
import MacKit
import SwiftUI

/// Which version of the app this is and which server it talks to, with the choice of the deployment that the iPhone
/// app has in its debug menu.
struct AboutPage: View {

    // MARK: - Dependencies
    let models: any ScreenModelFactory
    let profile: ProfileState

    // MARK: - Body
    var body: some View {
        SettingsForm {
            Section {
                HStack(spacing: 16) {
                    AppIconImage(size: 72)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: "Alldots").font(.system(size: 22, weight: .semibold))
                        if let version = Self.version(Bundle.main.infoDictionary ?? [:]) {
                            Text(verbatim: version).foregroundStyle(.secondary).textSelection(.enabled)
                        }
                    }
                }
                .padding(.vertical, 6)
                if let host = AccountFormat.host(of: profile.serverUrl) {
                    LabeledContent {
                        Text(verbatim: host).textSelection(.enabled)
                    } label: {
                        Text("settings.server", bundle: .module)
                    }
                }
            }
            ServerEnvironmentSection(models: models, signsOut: true)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.about)
    }

    // MARK: - Version
    static func version(_ info: [String: Any]) -> String? {
        guard let version = info["CFBundleShortVersionString"] as? String,
              let build = info["CFBundleVersion"] as? String else { return nil }
        return SettingsWords.text("settings.version", version, build)
    }
}

/// The icon of the app as the Dock shows it.
struct AppIconImage: View {

    let size: CGFloat

    var body: some View {
        Image(nsImage: NSApplication.shared.applicationIconImage)
            .resizable()
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

// MARK: - Preview
#Preview {
    AboutPage(models: ScriptedScreenModelFactory(), profile: ProfileState(serverUrl: "https://alldots.example.cz"))
        .frame(width: 600, height: 460)
}
