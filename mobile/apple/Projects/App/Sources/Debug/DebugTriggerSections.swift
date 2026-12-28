import CoreKit
import DesignSystem
import SleepFeature
import SwiftUI

/// The shortcut triggers of the debug alarm screen: post a notification with a debug code now, soon or at an exact
/// time, add the bundled shortcut that reacts to the code to Shortcuts, and list and cancel the triggers waiting. It
/// is the sections of a form, so the form that hosts it decides how it looks.
struct DebugTriggerSections: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: DebugTriggerViewModel

    // MARK: - State
    @State private var code = DebugTriggerPlan.codes[0]
    @State private var time = Date().addingTimeInterval(120)
    @State private var shortcutMissing = false
    @Environment(\.openURL)
    private var openURL

    // MARK: - Init
    /// `makeModel` runs once per screen, when SwiftUI creates the state object.
    init(makeModel: @autoclosure @escaping () -> DebugTriggerViewModel) {
        _viewModel = StateObject(wrappedValue: makeModel())
    }

    // MARK: - Body
    var body: some View {
        Group {
            posting
            exactTime
            shortcut
            waiting
        }
        .alert(
            Text("debug.trigger.failed"),
            isPresented: Binding(get: { viewModel.failure != nil }, set: { _ in viewModel.failure = nil })
        ) {
            Button(role: .cancel) {} label: { Text("debug.alarm.ok") }
        } message: {
            if let failure = viewModel.failure { Text(Self.message(failure)) }
        }
        .alert(Text("debug.trigger.failed"), isPresented: $shortcutMissing) {
            Button(role: .cancel) {} label: { Text("debug.alarm.ok") }
        } message: {
            Text("debug.trigger.failure.shortcutMissing")
        }
        .task { await viewModel.refresh() }
    }
}

// MARK: - Subviews
private extension DebugTriggerSections {

    var posting: some View {
        Section {
            Picker(selection: $code) {
                ForEach(DebugTriggerPlan.codes, id: \.self) { Text(verbatim: $0).tag($0) }
            } label: {
                Text("debug.trigger.code")
            }
            .accessibilityIdentifier(AppIdentifiers.debugTriggerCode)
            if viewModel.permission != .allowed {
                LabeledContent {
                    Text(Self.name(viewModel.permission))
                } label: {
                    Text("debug.trigger.permission")
                }
                if viewModel.permission == .undecided {
                    Button { Task { await viewModel.requestPermission() } } label: {
                        Text("debug.trigger.permission.request")
                    }
                    .listRowButton()
                    .accessibilityIdentifier(AppIdentifiers.debugTriggerRequestPermission)
                }
            }
            postButton("debug.trigger.in10s", seconds: 10, identifier: AppIdentifiers.debugTriggerIn10s)
            postButton("debug.trigger.in1m", seconds: 60, identifier: AppIdentifiers.debugTriggerIn1m)
            postButton("debug.trigger.in5m", seconds: 300, identifier: AppIdentifiers.debugTriggerIn5m)
        } header: {
            Text("debug.trigger.title")
        } footer: {
            Text(footer)
        }
    }

    var exactTime: some View {
        Section {
            DatePicker(selection: $time, displayedComponents: [.date, .hourAndMinute]) {
                Text("debug.trigger.time")
            }
            .accessibilityIdentifier(AppIdentifiers.debugTriggerTime)
            Button { Task { await viewModel.post(code: code, at: time) } } label: {
                Text("debug.trigger.schedule")
            }
            .listRowButton()
            .disabled(viewModel.busy)
            .accessibilityIdentifier(AppIdentifiers.debugTriggerSchedule)
        } header: {
            Text("debug.trigger.new")
        }
    }

    var shortcut: some View {
        Section {
            Button { addShortcut() } label: {
                Label {
                    Text(String(format: String(localized: "debug.trigger.shortcut.add"), locale: .current, code))
                } icon: {
                    Image(systemName: "square.stack.3d.up")
                }
            }
            .listRowButton()
            .accessibilityIdentifier(AppIdentifiers.debugTriggerAddShortcut)
        } footer: {
            Text(String(format: String(localized: "debug.trigger.shortcut.footer"), locale: .current, code))
        }
    }

    var waiting: some View {
        Section {
            if viewModel.waiting.isEmpty {
                Text("debug.trigger.empty").foregroundStyle(Theme.Colors.secondaryText)
            }
            ForEach(viewModel.waiting) { trigger in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(trigger.date.formatted(date: .abbreviated, time: .standard))
                        Text(verbatim: trigger.code)
                            .font(.footnote)
                            .foregroundStyle(Theme.Colors.secondaryText)
                    }
                    Spacer(minLength: Theme.Spacing.small)
                    Button(role: .destructive) { Task { await viewModel.cancel(trigger.id) } } label: {
                        Text("debug.alarm.cancel")
                    }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier(AppIdentifiers.debugTriggerCancelPrefix + trigger.id)
                }
            }
            if viewModel.waiting.count > 1 {
                Button(role: .destructive) { Task { await viewModel.cancelAll() } } label: {
                    Text("debug.trigger.cancelAll")
                }
                .listRowButton()
                .accessibilityIdentifier(AppIdentifiers.debugTriggerCancelAll)
            }
        } header: {
            Text("debug.trigger.list")
        }
    }

    var footer: LocalizedStringKey {
        viewModel.permission == .denied ? "debug.trigger.permission.denied.footer" : "debug.trigger.footer"
    }

    func postButton(_ key: LocalizedStringKey, seconds: TimeInterval, identifier: String) -> some View {
        Button { Task { await viewModel.post(code: code, in: seconds) } } label: { Text(key) }
            .listRowButton()
            .disabled(viewModel.busy)
            .accessibilityIdentifier(identifier)
    }

    /// Hands the bundled shortcut of the chosen code to Shortcuts under a name that shows the code.
    func addShortcut() {
        guard
            let source = Bundle.main.url(forResource: code, withExtension: "shortcut"),
            let file = ShortcutImporter.stage(
                source,
                as: String(format: String(localized: "debug.trigger.shortcut.name"), locale: .current, code),
                in: "debug-shortcuts/\(code)"
            )
        else {
            shortcutMissing = true
            return
        }
        ShortcutImporter.open(file, using: openURL)
    }
}

// MARK: - Copy
private extension DebugTriggerSections {

    static func name(_ permission: DebugTriggerViewModel.Permission) -> LocalizedStringKey {
        switch permission {
        case .undecided: "debug.trigger.permission.undecided"
        case .denied: "debug.trigger.permission.denied"
        case .allowed: "debug.trigger.permission.allowed"
        }
    }

    static func message(_ failure: DebugTriggerViewModel.Failure) -> LocalizedStringKey {
        switch failure {
        case .notAllowed: "debug.trigger.failure.notAllowed"
        case .inThePast: "debug.trigger.failure.inThePast"
        }
    }
}
