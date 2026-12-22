import CoreKit
import DesignSystem
import MacKit
import SwiftUI

// MARK: - Header
extension ItemDetailsPage {

    @ViewBuilder var headerActions: some View {
        if state.phase == .content, !isEvent {
            Button { send(.setFlagged(!state.flagged)) } label: {
                Image(systemName: state.flagged ? "flag.fill" : "flag")
                    .foregroundStyle(state.flagged ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
            }
            .macHelp(Text(state.flagged ? "tasks.row.unflag" : "tasks.row.flag", bundle: .module))
            .accessibilityIdentifier(MacTasksIdentifiers.detailsFlagButton)
        }
    }

    @ViewBuilder var headerMenu: some View {
        if state.phase == .content {
            if !isEvent {
                Button { send(.toggleDone) } label: {
                    Text(isClosed ? "tasks.menu.reopen" : "tasks.menu.complete", bundle: .module)
                }
                if !state.skipped {
                    Button { send(.skip) } label: { Text("tasks.row.skip", bundle: .module) }
                }
                if state.canSkipOccurrence {
                    Button { skipOccurrence() } label: { Text("details.skipOccurrence", bundle: .module) }
                }
                Divider()
            }
            Button { navigator.showSemp(about: [sempTarget]) } label: { Text("tasks.menu.askSemp", bundle: .module) }
            Divider()
            Button(role: .destructive) { isConfirmingDelete = true } label: {
                Text(isEvent ? "details.delete.event" : "details.delete.task", bundle: .module)
            }
        }
    }

    func skipOccurrence() {
        session.isSkipping = true
        send(.skipOccurrence)
    }

    // MARK: - Delete
    /// A repeating event asks whether the later occurrences go too.
    @ViewBuilder var deleteButtons: some View {
        if state.repeating {
            Button(role: .destructive) { send(.delete) } label: { Text("details.delete.thisEvent", bundle: .module) }
            Button(role: .destructive) { send(.deleteFollowing) } label: {
                Text("details.delete.futureEvents", bundle: .module)
            }
        } else {
            Button(role: .destructive) { send(.delete) } label: {
                Text(isEvent ? "details.delete.event" : "details.delete.task", bundle: .module)
            }
        }
    }

    // MARK: - Menu bar
    /// Only the page in a tab has the keys: at the side of a list they are the list's, whose selection may be another
    /// item than the one shown.
    var commands: [MacCommand] {
        guard state.phase == .content, placement == .tab else { return [] }
        var commands: [MacCommand] = []
        func add(
            _ id: String,
            _ title: String.LocalizationValue,
            _ shortcut: MacShortcut?,
            _ action: @escaping @MainActor () -> Void
        ) {
            commands.append(MacCommand(
                id, title: String(localized: title, bundle: .module), shortcut: shortcut, action: action
            ))
        }
        if !isEvent {
            add(
                "details.complete", isClosed ? "tasks.menu.reopen" : "tasks.menu.complete",
                MacShortcut(MacShortcut.return, [.command, .shift])
            ) { send(.toggleDone) }
            add("details.skip", "tasks.row.skip", nil) { send(.skip) }
            add(
                "details.flag", state.flagged ? "tasks.row.unflag" : "tasks.row.flag",
                MacShortcut("l", [.command, .shift])
            ) { send(.setFlagged(!session.store.currentState.flagged)) }
        }
        add("details.date", "tasks.menu.date", MacShortcut("d")) { openEditor = .date }
        add("details.project", "tasks.menu.project", MacShortcut("p", [.command, .option])) { openEditor = .project }
        add(
            "details.delete", isEvent ? "details.delete.event" : "details.delete.task", MacShortcut(MacShortcut.delete)
        ) {
            if let text = WritingFocus.current {
                text.deleteToBeginningOfLine(nil)
            } else {
                isConfirmingDelete = true
            }
        }
        return commands
    }
}

/// The question before an item is deleted from its details.
enum ItemDeletion {

    /// A repeating event asks, as the system Calendar does, by saying it repeats; anything else asks whether to delete.
    static func title(of state: ItemDetailsState) -> String {
        if state.repeating { return String(localized: "details.delete.repeating", bundle: .module) }
        return state.kind == .event
            ? String(localized: "details.delete.askEvent", bundle: .module)
            : String(localized: "details.delete.askTask", bundle: .module)
    }

    /// What deleting takes with the item: a series with every occurrence, done ones included, subtasks, and the
    /// attachments that stay.
    static func impact(of state: ItemDetailsState) -> String {
        if state.kind == .event { return String(localized: "details.delete.impactEvent", bundle: .module) }
        var parts: [String] = []
        if state.repeats != .never { parts.append(String(localized: "details.delete.impactSeries", bundle: .module)) }
        if !state.subtasks.isEmpty { parts.append(String(localized: "tasks.delete.withSubtasks", bundle: .module)) }
        parts.append(String(localized: "details.delete.impactTask", bundle: .module))
        switch state.files.count {
        case 0: break
        case 1: parts.append(String(localized: "details.delete.impactFile", bundle: .module))
        default:
            let files = String(localized: "details.delete.impactFiles", bundle: .module)
            parts.append(String(format: files, locale: .current, state.files.count))
        }
        return parts.joined(separator: " ")
    }
}
