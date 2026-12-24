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
            item("tasks.menu.edit", "pencil", .edit)
            Divider()
        }
        item(allClosed ? "tasks.menu.reopen" : "tasks.menu.complete", "checkmark.circle", .toggleDone)
        if rows.contains(where: { !$0.skipped }) { item("tasks.row.skip", "xmark.circle", .skip) }
        item(rows.allSatisfy(\.flagged) ? "tasks.row.unflag" : "tasks.row.flag", "flag", .toggleFlag)
        Divider()
        Menu {
            ForEach(TaskDateChoice.offered(on: .now), id: \.choice) { offer in
                Button { perform(.move(day: offer.day)) } label: {
                    Label { Text(verbatim: offer.choice.title) } icon: { Image(systemName: offer.choice.symbol) }
                }
            }
            if rows.allSatisfy({ $0.repeats == .never }) {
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
        Divider()
        item("tasks.menu.askSemp", "sparkles", .askSemp)
        Divider()
        Button(role: .destructive) { perform(.delete) } label: {
            Label { Text("tasks.row.delete", bundle: .module) } icon: { Image(systemName: "trash") }
        }
    }

    private var allClosed: Bool { rows.allSatisfy { $0.done || $0.skipped } }

    private func item(_ title: LocalizedStringKey, _ symbol: String, _ command: TaskCommand) -> some View {
        Button { perform(command) } label: {
            Label { Text(title, bundle: .module) } icon: { Image(systemName: symbol) }
        }
    }
}
