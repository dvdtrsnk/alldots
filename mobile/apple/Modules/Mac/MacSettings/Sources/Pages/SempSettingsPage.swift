import CoreKit
import MacKit
import SwiftUI

/// Semp: the language it writes in, and its health, which is the page of the Semp area.
struct SempSettingsPage: View {

    // MARK: - Dependencies
    @ObservedObject var store: ScreenStore<ProfileState, ProfileAction, AccountPage>

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            SettingsForm {
                Section {
                    Picker(selection: language) {
                        ForEach(store.state.locales, id: \.self) { Text(verbatim: Self.name(of: $0)).tag($0) }
                    } label: {
                        SettingsLabel("profile.row.language", detail: "settings.semp.language.hint")
                    }
                    .disabled(store.state.localeSaving)
                    .accessibilityIdentifier(MacSettingsIdentifiers.language)
                }
            }
            .scrollDisabled(true)
            .fixedSize(horizontal: false, vertical: true)
            MacEmbeddedPage(.semp(.status))
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.semp)
    }

    // MARK: - Private
    private var language: Binding<String> {
        Binding(get: { store.state.locale ?? "" }, set: { store.send(.changeLocale($0), keepingWhile: \.localeSaving) })
    }

    static func name(of locale: String) -> String {
        switch locale {
        case "cs": String(localized: "profile.language.cs", bundle: .module)
        case "en": String(localized: "profile.language.en", bundle: .module)
        default: locale
        }
    }
}

// MARK: - Preview
#Preview {
    SempSettingsPage(store: ScreenStore(ScriptedProfileScreenModel(
        state: ProfileState(phase: .content, locale: "cs", locales: ["cs", "en"])
    )))
    .frame(width: 600, height: 480)
}
