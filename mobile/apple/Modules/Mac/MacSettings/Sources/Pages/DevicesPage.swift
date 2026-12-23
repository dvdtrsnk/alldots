import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The devices the person is signed in on: this one, and the others, each of which can be signed out after a
/// confirmation.
struct DevicesPage: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<DevicesState, DevicesAction, Never>

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeDevices()))
    }

    // MARK: - Body
    var body: some View {
        content
            .observing(store)
            .confirmationDialog(
                Text(verbatim: question),
                isPresented: Binding(get: { store.state.confirm != nil }, set: { if !$0 { store.send(.cancel) } }),
                titleVisibility: .visible
            ) {
                Button(role: .destructive) { store.send(.confirm, keepingWhile: \.working) } label: {
                    Text("devices.signOut", bundle: .module)
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.devicesConfirm)
            }
            .settingsFailure("devices.failed", store.state.writeFailure) { store.send(.dismissFailure) }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSettingsIdentifiers.devices)
    }
}

// MARK: - Subviews
private extension DevicesPage {

    @ViewBuilder var content: some View {
        switch store.state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(store.state.failure) { store.send(.retry) })
        case .content: list
        }
    }

    var list: some View {
        SettingsForm {
            if let current = store.state.current {
                Section {
                    DeviceRow(device: current, isCurrent: true)
                        .accessibilityIdentifier(MacSettingsIdentifiers.devicesCurrent)
                } header: {
                    Text("devices.current", bundle: .module)
                }
            }
            Section {
                if store.state.others.isEmpty {
                    Text("devices.none", bundle: .module).foregroundStyle(.secondary)
                }
                ForEach(store.state.others) { device in
                    HStack {
                        DeviceRow(device: device, isCurrent: false)
                        Spacer(minLength: 12)
                        Button { store.send(.ask(deviceId: device.id)) } label: {
                            Text("devices.signOutOne", bundle: .module)
                        }
                        .accessibilityIdentifier(MacSettingsIdentifiers.devicePrefix + device.id)
                    }
                }
            } header: {
                HStack {
                    Text("devices.others", bundle: .module)
                    Spacer()
                    if store.state.others.count > 1 {
                        Button { store.send(.askOthers) } label: { Text("devices.signOutOthers", bundle: .module) }
                            .controlSize(.small)
                            .accessibilityIdentifier(MacSettingsIdentifiers.devicesSignOutOthers)
                    }
                }
            } footer: {
                SettingsFooter("devices.hint")
            }
        }
        .disabled(store.state.working)
    }

    var question: String {
        switch store.state.confirm {
        case .one(let device): SettingsWords.text("devices.confirm.one", DeviceRow.name(of: device))
        case .others: String(localized: "devices.confirm.others", bundle: .module)
        case nil: ""
        }
    }
}

/// One signed-in device: its symbol, its name, where it runs and when it was last used and first signed in.
struct DeviceRow: View {

    // MARK: - Dependencies
    let device: DeviceItem
    let isCurrent: Bool

    // MARK: - Body
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 18))
                .foregroundStyle(.secondary)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: Self.name(of: device))
                Text(verbatim: detail).font(MacTypography.caption).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: - Words
    /// The device's own name, or the name of its kind when it has none.
    static func name(of device: DeviceItem) -> String {
        if let name = device.name { return name }
        return switch device.kind {
        case .iphone: String(localized: "devices.kind.iphone", bundle: .module)
        case .ipad: String(localized: "devices.kind.ipad", bundle: .module)
        case .mac: String(localized: "devices.kind.mac", bundle: .module)
        case .browser: String(localized: "devices.kind.browser", bundle: .module)
        case .unknown: String(localized: "devices.kind.unknown", bundle: .module)
        }
    }

    private var platform: String {
        switch device.platform {
        case .web: String(localized: "devices.platform.web", bundle: .module)
        case .ios: String(localized: "devices.platform.ios", bundle: .module)
        case .macos: String(localized: "devices.platform.macos", bundle: .module)
        case .unknown: String(localized: "devices.platform.unknown", bundle: .module)
        }
    }

    private var detail: String {
        let parts: [String?] = if isCurrent {
            [platform, String(localized: "devices.activeNow", bundle: .module)]
        } else {
            [
                platform, AccountFormat.relative(device.lastSeenAt),
                AccountFormat.day(device.createdAt).map { SettingsWords.text("devices.since", $0) }
            ]
        }
        return parts.compactMap { $0 }.joined(separator: " · ")
    }

    private var symbol: String {
        switch device.kind {
        case .iphone: "iphone"
        case .ipad: "ipad"
        case .mac: "laptopcomputer"
        case .browser: "globe"
        case .unknown: "questionmark.circle"
        }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.devices = {
        ScriptedDevicesScreenModel(state: DevicesState(
            phase: .content,
            current: DeviceItem(
                id: "s1", kind: .mac, platform: .macos, name: "Mac mini", createdAt: "2026-10-01T10:00:00Z",
                lastSeenAt: "2026-10-21T10:00:00Z"
            ),
            others: [DeviceItem(
                id: "s2", kind: .iphone, platform: .ios, name: "iPhone 17 Pro", createdAt: "2026-09-12T10:00:00Z",
                lastSeenAt: "2026-10-21T08:00:00Z"
            )]
        ))
    }
    return DevicesPage(models: models).frame(width: 600, height: 480)
}
