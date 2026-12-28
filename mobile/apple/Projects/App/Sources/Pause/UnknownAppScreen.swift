import DesignSystem
import SwiftUI

/// Tells the person that an app is not in Alldots' list and how to add it by hand: the name the phone reported, the
/// three steps of the manual route and the buttons that add the manual shortcut and open Shortcuts.
struct UnknownAppScreen: View {

    // MARK: - Dependencies
    let appName: String
    let close: () -> Void

    // MARK: - State
    @Environment(\.openURL)
    private var openURL

    // MARK: - Body
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.large) {
                    Text("unknownApp.title").font(.title.bold())
                    Text("unknownApp.explanation").foregroundStyle(Theme.Colors.secondaryText)
                    name
                    steps
                    buttons
                }
                .padding(Theme.Spacing.medium)
            }
            .background(Theme.Colors.groupedBackground)
            .navigationTitle(Text("unknownApp.navigationTitle"))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(action: close) { Text("unknownApp.close") }
                        .accessibilityIdentifier(AppIdentifiers.unknownAppClose)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AppIdentifiers.unknownApp)
    }
}

// MARK: - Subviews
private extension UnknownAppScreen {

    var name: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            Text("unknownApp.name").font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
            Text(verbatim: appName)
                .font(.headline)
                .textSelection(.enabled)
                .accessibilityIdentifier(AppIdentifiers.unknownAppName)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Theme.Spacing.medium)
        .background(Theme.Colors.card, in: .rect(cornerRadius: Theme.Radius.card))
    }

    var steps: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
            ForEach(Self.steps.indices, id: \.self) { index in
                Label {
                    Text(Self.steps[index])
                } icon: {
                    Text(verbatim: "\(index + 1)").font(.callout.weight(.semibold).monospacedDigit())
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AppIdentifiers.unknownAppSteps)
    }

    var buttons: some View {
        VStack(spacing: Theme.Spacing.small) {
            Button(action: addShortcut) {
                Text("unknownApp.addShortcut").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier(AppIdentifiers.unknownAppAddShortcut)
            Button(action: openShortcuts) {
                Text("unknownApp.openShortcuts").frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier(AppIdentifiers.unknownAppOpenShortcuts)
        }
        .controlSize(.large)
    }

    static let steps: [LocalizedStringKey] = ["unknownApp.step1", "unknownApp.step2", "unknownApp.step3"]

    func addShortcut() {
        if let file = AppBlockingShortcutFile.staged(.manual) { ShortcutImporter.open(file, using: openURL) }
    }

    func openShortcuts() {
        if let url = URL(string: "shortcuts://") { openURL(url) }
    }
}

// MARK: - Preview
#Preview {
    UnknownAppScreen(appName: "Stocks Pro", close: {})
}
