import CoreKit
import MacKit
import SwiftUI

/// What the list can do with tasks, from the menu of a row, the menu bar or a key.
enum TaskCommand: Equatable {

    case open, openInTab, edit
    case toggleDone, skip, toggleFlag
    case move(day: String?)
    case pickDate, pickProject
    case indent, outdent
    case askSemp
    case delete

    /// Whether the command changes its tasks, and so is only for those the person may change.
    var writes: Bool {
        switch self {
        case .open, .openInTab, .askSemp: false
        case .edit, .toggleDone, .skip, .toggleFlag, .move, .pickDate, .pickProject, .indent, .outdent, .delete: true
        }
    }

    /// The tasks of `rows` the command is about.
    func targets(in rows: [TaskRow]) -> [TaskRow] {
        writes ? rows.filter(\.mayChange) : rows
    }
}

/// The menu of a row, about the row or, with a selection, about all the selected tasks.
struct TaskRowMenu: View {

    // MARK: - Dependencies
    let rows: [TaskRow]
    let perform: (TaskCommand) -> Void

    // MARK: - Body
    var body: some View {
        if rows.count == 1 {
            item("tasks.menu.open", "sidebar.right", .open)
            item("tasks.menu.openInTab", "plus.square.on.square", .openInTab)
            if rows[0].mayChange { item("tasks.menu.edit", "pencil", .edit) }
            Divider()
        }
        if !writable.isEmpty {
            writing
            Divider()
        }
        item("tasks.menu.askSemp", "sparkles", .askSemp)
        if !writable.isEmpty {
            Divider()
            Button(role: .destructive) { perform(.delete) } label: {
                Label { Text("tasks.row.delete", bundle: .module) } icon: { Image(systemName: "trash") }
            }
        }
    }

    /// The entries that change tasks, worded by the ones they would change.
    @ViewBuilder private var writing: some View {
        item(allClosed ? "tasks.menu.reopen" : "tasks.menu.complete", "checkmark.circle", .toggleDone)
        if writable.contains(where: { !$0.skipped }) { item("tasks.row.skip", "xmark.circle", .skip) }
        item(writable.allSatisfy(\.flagged) ? "tasks.row.unflag" : "tasks.row.flag", "flag", .toggleFlag)
        Divider()
        Menu {
            ForEach(TaskDateChoice.offered(on: .now), id: \.choice) { offer in
                Button { perform(.move(day: offer.day)) } label: {
                    Label { Text(verbatim: offer.choice.title) } icon: { Image(systemName: offer.choice.symbol) }
                }
            }
            if writable.allSatisfy({ $0.repeats == .never }) {
                item("tasks.section.noDate", "calendar.badge.minus", .move(day: nil))
            }
            Divider()
            item("tasks.editor.date.custom", "calendar", .pickDate)
        } label: {
            Label { Text("tasks.editor.date", bundle: .module) } icon: { Image(systemName: "calendar") }
        }
        item("tasks.menu.project", "folder", .pickProject)
        if rows.count == 1 {
            if rows[0].canIndent { item("tasks.row.indent", "increase.indent", .indent) }
            if rows[0].canOutdent { item("tasks.row.outdent", "decrease.indent", .outdent) }
        }
    }

    private var writable: [TaskRow] { rows.filter(\.mayChange) }

    private var allClosed: Bool { writable.allSatisfy { $0.done || $0.skipped } }

    private func item(_ title: LocalizedStringKey, _ symbol: String, _ command: TaskCommand) -> some View {
        Button { perform(command) } label: {
            Label { Text(title, bundle: .module) } icon: { Image(systemName: symbol) }
        }
    }
}
