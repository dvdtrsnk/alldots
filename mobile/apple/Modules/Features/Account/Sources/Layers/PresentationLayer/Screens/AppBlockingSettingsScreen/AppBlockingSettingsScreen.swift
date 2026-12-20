import CoreKit
import DesignSystem
import SwiftUI

/// The settings of App blocking: the page Alldots opens on while a pause runs, how long the pause lasts, for how long
/// after going on to an app opening it again is not paused, the shortcuts that add the Shortcuts automation which
/// starts one, and what the pauses add up to. A choice applies at once; the screen ends when the app module is
/// switched off.
struct AppBlockingSettingsScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: AppBlockingSettingsViewModel
    /// How many apps the app recognises by name.
    let recognisedApps: Int
    /// The file of a shortcut to hand to Shortcuts; nil when the app has none.
    let shortcutFile: @MainActor (AppBlockingShortcutKind) -> URL?

    // MARK: - State
    @Environment(\.openURL)
    private var openURL

    // MARK: - Init
    /// `viewModel` runs once per screen, when SwiftUI creates the state object.
    init(
        recognisedApps: Int,
        shortcutFile: @escaping @MainActor (AppBlockingShortcutKind) -> URL?,
        viewModel: @autoclosure @escaping () -> AppBlockingSettingsViewModel
    ) {
        self.recognisedApps = recognisedApps
        self.shortcutFile = shortcutFile
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("appBlocking.title", bundle: .module))
            .inlineNavigationTitle()
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(AccountIdentifiers.appBlockingScreen)
            .observing(leavingWhen: viewModel.isClosing) { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension AppBlockingSettingsScreen {

    var state: AppBlockingSettingsState {
        viewModel.state
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading:
            StatusView(.loading)
        case .failed:
            StatusView(.failure(message: Text(FailureKind.message(for: state.failure)), retry: { viewModel.retry() }))
        case .ready:
            form
        }
    }

    var form: some View {
        Form {
            choices
            shortcuts
            statistics
        }
        .formStyle(.grouped)
    }

    var choices: some View {
        Section {
            Picker(selection: landingPage) {
                ForEach(AppBlockingLandingPage.allCases, id: \.self) { page in
                    Text(page.title, bundle: .module).tag(page)
                }
            } label: {
                Text("appBlocking.landing.title", bundle: .module)
            }
            .accessibilityIdentifier(AccountIdentifiers.appBlockingLanding)
            Picker(selection: waitSeconds) {
                ForEach(AppBlockingFormat.waitOptions(current: state.settings.waitSeconds), id: \.self) { seconds in
                    Text(verbatim: AppBlockingFormat.duration(seconds: seconds)).tag(seconds)
                }
            } label: {
                Text("appBlocking.wait.title", bundle: .module)
            }
            .accessibilityIdentifier(AccountIdentifiers.appBlockingWait)
            Picker(selection: returnMinutes) {
                ForEach(AppBlockingFormat.returnOptions(current: state.settings.returnMinutes), id: \.self) { minutes in
                    if minutes == 0 {
                        Text("appBlocking.return.off", bundle: .module).tag(minutes)
                    } else {
                        Text(verbatim: AppBlockingFormat.duration(seconds: minutes * 60)).tag(minutes)
                    }
                }
            } label: {
                Text("appBlocking.return.title", bundle: .module)
            }
            .accessibilityIdentifier(AccountIdentifiers.appBlockingReturn)
            Toggle(isOn: allowSkip) {
                Text("appBlocking.allowSkip.title", bundle: .module)
            }
            .accessibilityIdentifier(AccountIdentifiers.appBlockingAllowSkip)
        } footer: {
            if state.saveFailed {
                Text("appBlocking.saveFailed", bundle: .module).foregroundStyle(Theme.Colors.destructive)
            } else {
                VStack(alignment: .leading, spacing: Theme.Spacing.small) {
                    Text("appBlocking.choices.footer", bundle: .module)
                    Text("appBlocking.return.footer", bundle: .module)
                    Text("appBlocking.allowSkip.footer", bundle: .module)
                }
            }
        }
    }

    var shortcuts: some View {
        Section {
            ForEach(Self.steps.indices, id: \.self) { index in
                Label {
                    Text(Self.steps[index], bundle: .module)
                } icon: {
                    Text(verbatim: "\(index + 1)").font(.callout.weight(.semibold).monospacedDigit())
                }
            }
            Button { addShortcut(.automatic) } label: {
                Text("appBlocking.shortcut.add", bundle: .module).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier(AccountIdentifiers.appBlockingAddShortcut)
            Button { addShortcut(.manual) } label: {
                Text("appBlocking.shortcut.addManual", bundle: .module).frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier(AccountIdentifiers.appBlockingAddManualShortcut)
            LabeledContent {
                Text(verbatim: recognisedApps.formatted())
            } label: {
                Text("appBlocking.shortcut.recognised", bundle: .module)
            }
            .accessibilityIdentifier(AccountIdentifiers.appBlockingRecognisedApps)
        } header: {
            Text("appBlocking.setup.header", bundle: .module)
        } footer: {
            Text("appBlocking.shortcut.footer", bundle: .module)
        }
    }

    var statistics: some View {
        Section {
            if let stats = state.stats {
                LabeledContent {
                    Text(verbatim: stats.pauses.formatted())
                } label: {
                    Text("appBlocking.stats.pauses", bundle: .module)
                }
                LabeledContent {
                    Text(verbatim: stats.resisted.formatted())
                } label: {
                    Text("appBlocking.stats.resisted", bundle: .module)
                }
                LabeledContent {
                    Text(verbatim: AppBlockingFormat.duration(seconds: stats.resistedSeconds))
                } label: {
                    Text("appBlocking.stats.time", bundle: .module)
                }
            } else {
                Text("appBlocking.stats.unavailable", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
            }
        } header: {
            Text("appBlocking.stats.header", bundle: .module)
        } footer: {
            Text("appBlocking.stats.footer", bundle: .module)
        }
        .accessibilityIdentifier(AccountIdentifiers.appBlockingStats)
    }

    static let steps: [LocalizedStringKey] = [
        "appBlocking.setup.step1", "appBlocking.setup.step2", "appBlocking.setup.step3"
    ]

    func addShortcut(_ kind: AppBlockingShortcutKind) {
        if let file = shortcutFile(kind) { ShortcutImporter.open(file, using: openURL) }
    }

    var landingPage: Binding<AppBlockingLandingPage> {
        Binding(get: { state.settings.landingPage }, set: { viewModel.setLandingPage($0) })
    }

    var waitSeconds: Binding<Int> {
        Binding(get: { state.settings.waitSeconds }, set: { viewModel.setWaitSeconds($0) })
    }

    var returnMinutes: Binding<Int> {
        Binding(get: { state.settings.returnMinutes }, set: { viewModel.setReturnMinutes($0) })
    }

    var allowSkip: Binding<Bool> {
        Binding(get: { state.settings.allowSkip }, set: { viewModel.setAllowSkip($0) })
    }
}

// MARK: - Texts
private extension AppBlockingLandingPage {

    var title: LocalizedStringKey {
        switch self {
        case .overview: "appBlocking.landing.overview"
        case .calendar: "appBlocking.landing.calendar"
        case .journal: "appBlocking.landing.journal"
        }
    }
}

// MARK: - Preview
@MainActor
private func previewScreen(_ state: AppBlockingSettingsState) -> some View {
    NavigationStack {
        AppBlockingSettingsScreen(
            recognisedApps: 748,
            shortcutFile: { _ in nil },
            viewModel: AppBlockingSettingsViewModel(model: ScriptedAppBlockingSettingsScreenModel(state: state))
        )
    }
}

#Preview("Ready") {
    previewScreen(
        AppBlockingSettingsState(
            phase: .ready,
            settings: AppBlockingSettings(landingPage: .calendar, waitSeconds: 30, returnMinutes: 10),
            stats: AppBlockingStats(pauses: 12, resisted: 9, resistedSeconds: 214)
        )
    )
}

#Preview("Save failed") {
    previewScreen(AppBlockingSettingsState(phase: .ready, saveFailed: true))
}

#Preview("Failed") {
    previewScreen(AppBlockingSettingsState(phase: .failed, failure: .unavailable))
}
