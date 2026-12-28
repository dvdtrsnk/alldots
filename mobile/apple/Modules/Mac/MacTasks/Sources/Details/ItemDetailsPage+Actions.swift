import CoreKit
import MacKit
import SwiftUI

// MARK: - Header
extension ItemDetailsPage {

    @ViewBuilder var headerActions: some View {
        if state.phase == .content, !isEvent, mayEdit {
            Button { send(.setFlagged(!state.flagged)) } label: {
                Image(systemName: state.flagged ? "flag.fill" : "flag")
                    .foregroundStyle(state.flagged ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
            }
            .macHelp(Text(state.flagged ? "tasks.row.unflag" : "tasks.row.flag", bundle: .module))
            .accessibilityIdentifier(MacTasksIdentifiers.detailsFlagButton)
        } else if state.phase == .content, !isEvent, state.flagged {
            // A person who may not change the flag still sees it.
            Image(systemName: "flag.fill")
                .foregroundStyle(.orange)
                .accessibilityLabel(Text("tasks.row.flagged", bundle: .module))
        }
    }

    @ViewBuilder var headerMenu: some View {
        if state.phase == .content {
            if !isEvent, mayEdit {
                Button { send(.toggleDone) } label: {
                    Text(isClosed ? "tasks.menu.reopen" : "tasks.menu.complete", bundle: .module)
                }
                if !state.skipped {
                    Button { send(.skip) } label: { Text("tasks.row.skip", bundle: .module) }
                }
                if state.canSkipOccurrence {
                    Button { send(.skipOccurrence) } label: { Text("details.skipOccurrence", bundle: .module) }
                }
                Divider()
            }
            Button { navigator.showSemp(about: [sempTarget]) } label: { Text("tasks.menu.askSemp", bundle: .module) }
            if mayEditFields {
                Divider()
                Button(role: .destructive) { isConfirmingDelete = true } label: {
                    Text(isEvent ? "details.delete.event" : "details.delete.task", bundle: .module)
                }
            }
        }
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
        // Every command of the menu bar writes.
        guard state.phase == .content, placement == .tab, mayEdit else { return [] }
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
            if !state.skipped { add("details.skip", "tasks.row.skip", nil) { send(.skip) } }
            add(
                "details.flag", state.flagged ? "tasks.row.unflag" : "tasks.row.flag",
                MacShortcut("l", [.command, .shift])
            ) { send(.setFlagged(!session.store.currentState.flagged)) }
        }
        if mayEditFields { add("details.date", "tasks.menu.date", MacShortcut("d")) { openEditor = .date } }
        add("details.project", "tasks.menu.project", MacShortcut("p", [.command, .option])) { openEditor = .project }
        guard mayEditFields else { return commands }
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
