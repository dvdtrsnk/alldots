import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The settings of App blocking: the page Alldots opens on while a pause runs on the iPhone, how long the pause lasts,
/// for how long opening an app again is not paused, and what the pauses add up to. The automation that starts a pause
/// is one of the iPhone's Shortcuts, so it is set up there. The page ends when the app module is switched off.
struct AppBlockingPage: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<
        AppBlockingSettingsState, AppBlockingSettingsAction, AppBlockingSettingsEffect
    >
    private let open: (MacSettingsPage) -> Void

    // MARK: - Init
    init(models: any ScreenModelFactory, open: @escaping (MacSettingsPage) -> Void) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeAppBlockingSettings()))
        self.open = open
    }

    // MARK: - Body
    var body: some View {
        content
            .observing(store) { effect in
                switch effect {
                case .close: open(.modules)
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSettingsIdentifiers.appBlocking)
    }
}

// MARK: - Subviews
private extension AppBlockingPage {

    var state: AppBlockingSettingsState { store.state }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .failed: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .ready:
            SettingsForm {
                Section {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Image(systemName: "iphone").foregroundStyle(.secondary).accessibilityHidden(true)
                        SettingsLabel("appBlocking.phone.title", detail: "appBlocking.phone.detail")
                    }
                }
                pause
                returning
                statistics
            }
        }
    }

    var pause: some View {
        Section {
            Picker(selection: choice(\.landingPage) { .setLandingPage($0) }) {
                ForEach(AppBlockingLandingPage.allCases, id: \.self) { Text(verbatim: $0.name).tag($0) }
            } label: {
                SettingsLabel("appBlocking.landing.title", detail: "appBlocking.choices.footer")
            }
            .accessibilityIdentifier(MacSettingsIdentifiers.appBlockingLanding)
            Picker(selection: choice(\.waitSeconds) { .setWaitSeconds($0) }) {
                ForEach(Self.options(AppBlockingRules.waitChoices, stored: state.settings.waitSeconds), id: \.self) {
                    Text(verbatim: AccountFormat.duration(seconds: $0)).tag($0)
                }
            } label: {
                Text("appBlocking.wait.title", bundle: .module)
            }
            .accessibilityIdentifier(MacSettingsIdentifiers.appBlockingWait)
            Toggle(isOn: choice(\.allowSkip) { .setAllowSkip($0) }) {
                SettingsLabel("appBlocking.allowSkip.title", detail: "appBlocking.allowSkip.footer")
            }
            .accessibilityIdentifier(MacSettingsIdentifiers.appBlockingAllowSkip)
        }
    }

    var returning: some View {
        Section {
            Picker(selection: choice(\.returnMinutes) { .setReturnMinutes($0) }) {
                ForEach(
                    Self.options(AppBlockingRules.returnChoices, stored: state.settings.returnMinutes), id: \.self
                ) { minutes in
                    if minutes == 0 {
                        Text("appBlocking.return.off", bundle: .module).tag(minutes)
                    } else {
                        Text(verbatim: AccountFormat.duration(seconds: minutes * 60)).tag(minutes)
                    }
                }
            } label: {
                SettingsLabel("appBlocking.return.title", detail: "appBlocking.return.footer")
            }
            .accessibilityIdentifier(MacSettingsIdentifiers.appBlockingReturn)
        } footer: {
            if state.saveFailed {
                SettingsFooter("appBlocking.saveFailed", color: Theme.Colors.destructive)
            }
        }
    }

    var statistics: some View {
        Section {
            if let stats = state.stats {
                HStack(spacing: 0) {
                    figure("appBlocking.stats.pauses", stats.pauses.formatted())
                    figure("appBlocking.stats.resisted", stats.resisted.formatted())
                    figure("appBlocking.stats.time", AccountFormat.duration(seconds: stats.resistedSeconds))
                }
                .padding(.vertical, 4)
            } else {
                Text("appBlocking.stats.unavailable", bundle: .module).foregroundStyle(.secondary)
            }
        } header: {
            Text("appBlocking.stats.header", bundle: .module)
        } footer: {
            SettingsFooter("appBlocking.stats.footer")
        }
        .accessibilityIdentifier(MacSettingsIdentifiers.appBlockingStats)
    }

    func figure(_ title: LocalizedStringKey, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title, bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
            Text(verbatim: value).font(.system(size: 20, weight: .semibold))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    func choice<Value>(
        _ value: KeyPath<AppBlockingSettings, Value>,
        _ action: @escaping (Value) -> AppBlockingSettingsAction
    ) -> Binding<Value> {
        Binding(get: { store.state.settings[keyPath: value] }, set: { store.send(action($0), keepingWhile: \.saving) })
    }
}

// MARK: - Options
extension AppBlockingPage {

    /// The values a menu offers: the choices of the shared rules, and the stored one when it is none of them.
    static func options(_ choices: [Int], stored: Int) -> [Int] { Set(choices + [stored]).sorted() }
}

private extension AppBlockingLandingPage {

    var name: String {
        switch self {
        case .overview: String(localized: "appBlocking.landing.overview", bundle: .module)
        case .calendar: String(localized: "appBlocking.landing.calendar", bundle: .module)
        case .journal: String(localized: "appBlocking.landing.journal", bundle: .module)
        }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.appBlockingSettings = {
        ScriptedAppBlockingSettingsScreenModel(state: AppBlockingSettingsState(
            phase: .ready, stats: AppBlockingStats(pauses: 12, resisted: 9, resistedSeconds: 214)
        ))
    }
    return AppBlockingPage(models: models) { _ in }.frame(width: 600, height: 560)
}
