import AppKit
import MacKit
import SwiftUI

/// The keys of the app's commands. A click on a command's keys waits for the new ones: Esc keeps the old, ⌫ takes
/// them away. The choice stays on this Mac.
struct ShortcutsPage: View {

    // MARK: - State
    @ObservedObject private var store: MacShortcutStore
    @StateObject private var recorder = ShortcutRecorder()

    // MARK: - Init
    init(store: MacShortcutStore = .shared) {
        _store = ObservedObject(wrappedValue: store)
    }

    // MARK: - Body
    var body: some View {
        SettingsForm {
            Section {
                Button { store.resetAll() } label: { Text("shortcuts.resetAll", bundle: .module) }
                    .disabled(!store.hasChanges)
                    .accessibilityIdentifier(MacSettingsIdentifiers.shortcutsResetAll)
            } footer: {
                SettingsFooter("shortcuts.hint")
            }
            ForEach(MacAppAction.Section.allCases, id: \.self) { section in
                Section {
                    ForEach(MacAppAction.actions(in: section), id: \.self) { row($0) }
                } header: {
                    Text(verbatim: Self.title(of: section))
                }
            }
        }
        .onDisappear { recorder.stop() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.shortcuts)
    }

    // MARK: - Subviews
    private func row(_ action: MacAppAction) -> some View {
        let isRecorded = recorder.action == action
        return LabeledContent {
            HStack(spacing: MacMetrics.Spacing.small) {
                if store.isChanged(action) {
                    Button { store.reset(action) } label: { Image(systemName: "arrow.uturn.backward") }
                        .macButton(.icon)
                        .macHelp(Text("shortcuts.reset", bundle: .module))
                        .accessibilityIdentifier(MacSettingsIdentifiers.shortcutResetPrefix + action.key)
                }
                Button {
                    if isRecorded { recorder.stop() } else { recorder.start(action, in: store) }
                } label: {
                    keys(of: action, isRecorded: isRecorded).frame(minWidth: 96)
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.shortcutPrefix + action.key)
            }
        } label: {
            SettingsLabel(Text(verbatim: Self.title(of: action)), detail: note(of: action))
        }
    }

    private func keys(of action: MacAppAction, isRecorded: Bool) -> Text {
        if isRecorded { return Text("shortcuts.recording", bundle: .module) }
        guard let shortcut = store.shortcut(action) else { return Text("shortcuts.none", bundle: .module) }
        return Text(verbatim: shortcut.display)
    }

    /// What the last try to record the keys of `action` met.
    private func note(of action: MacAppAction) -> Text? {
        switch recorder.note {
        case .reserved(action): Text("shortcuts.reserved", bundle: .module)
        case .took(action, let other): Text("shortcuts.took \(Self.title(of: other))", bundle: .module)
        case .reserved, .took, nil: nil
        }
    }

    // MARK: - Titles
    private static func title(of section: MacAppAction.Section) -> String {
        switch section {
        case .tabs: String(localized: "shortcuts.section.tabs", bundle: .module)
        case .workspaces: String(localized: "shortcuts.section.workspaces", bundle: .module)
        case .splits: String(localized: "shortcuts.section.splits", bundle: .module)
        case .navigation: String(localized: "shortcuts.section.navigation", bundle: .module)
        case .creating: String(localized: "shortcuts.section.creating", bundle: .module)
        case .view: String(localized: "shortcuts.section.view", bundle: .module)
        }
    }

    /// A literal with a value in it would be looked up as its format, so the key is made before it is asked for.
    private static func title(ofKey key: String) -> String {
        String(localized: String.LocalizationValue(key), bundle: .module)
    }

    static func title(of action: MacAppAction) -> String {
        switch action {
        case .tab(let number): String(localized: "shortcuts.action.tab \(number)", bundle: .module)
        case .workspace(let number): String(localized: "shortcuts.action.workspace \(number)", bundle: .module)
        case .split(let number): String(localized: "shortcuts.action.split \(number)", bundle: .module)
        case .area(let number): String(localized: "shortcuts.action.area \(number)", bundle: .module)
        case .newTab, .reopenTab, .closeTab, .newWorkspace, .closeWorkspace, .newWindow, .closeWindow,
            .newTask, .newEvent, .newProject, .newCapture, .newMessage, .find, .findNext, .findPrevious,
            .toggleSidebar, .toggleSemp, .zoomIn, .zoomOut, .zoomReset, .nextTab, .previousTab, .pinTab,
            .nextWorkspace, .previousWorkspace, .addSplit, .closeSplit, .nextSplit, .previousSplit,
            .moveTabLeft, .moveTabRight, .growSplit, .shrinkSplit, .equalizeSplits, .back, .forward,
            .previousInPeek, .nextInPeek, .search, .today:
            title(ofKey: "shortcuts.action.\(action.key)")
        }
    }
}
