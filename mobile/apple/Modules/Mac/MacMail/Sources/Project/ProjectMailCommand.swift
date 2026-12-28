import CoreKit
import MacKit

/// What the person can do with a conversation of a project's mail: answer it from their own account, open it in their
/// own mail and take it out of the project. Nothing files, flags or marks it.
enum ProjectMailCommand: CaseIterable, Hashable {

    case reply, replyAll, forward
    case openOwn, takeOut

    func isOffered(_ state: ProjectMailThreadState) -> Bool {
        guard state.phase == .content else { return false }
        return switch self {
        case .reply, .replyAll, .forward: state.canReply
        case .openOwn: state.hasOwn
        case .takeOut: state.canRemove && !state.takingOut
        }
    }

    /// The command of a single key: R answers, ⇧R answers all and F forwards. Delete, E, L and U do nothing.
    static func command(_ press: MacKeyPress, state: ProjectMailThreadState) -> ProjectMailCommand? {
        guard press.isPlain, case .character(let key) = press.key else { return nil }
        let command: ProjectMailCommand? = switch key {
        case "r": press.isShift ? .replyAll : .reply
        case "f": .forward
        default: nil
        }
        return command.flatMap { $0.isOffered(state) ? $0 : nil }
    }

    /// The commands of the menu bar while the conversation is in front.
    @MainActor
    static func menuCommands(
        _ state: ProjectMailThreadState, perform: @escaping @MainActor (ProjectMailCommand) -> Void
    ) -> [MacCommand] {
        allCases.map { command in
            MacCommand(
                command.identifier, title: command.title, symbol: command.symbol, shortcut: command.shortcut,
                isEnabled: command.isOffered(state)
            ) { perform(command) }
        }
    }

    var title: String {
        switch self {
        case .reply: mailText("mail.reply")
        case .replyAll: mailText("mail.replyAll")
        case .forward: mailText("mail.forward")
        case .openOwn: mailText("projectMail.openOwn")
        case .takeOut: mailText("projectMail.takeOut") + "\u{2026}"
        }
    }

    var symbol: String {
        switch self {
        case .reply: "arrowshape.turn.up.left"
        case .replyAll: "arrowshape.turn.up.left.2"
        case .forward: "arrowshape.turn.up.right"
        case .openOwn: "envelope.open"
        case .takeOut: "minus.circle"
        }
    }

    var shortcut: MacShortcut? {
        switch self {
        case .reply: MacShortcut("r")
        case .replyAll: MacShortcut("r", [.command, .shift])
        case .forward: MacShortcut("f", [.command, .shift])
        case .openOwn, .takeOut: nil
        }
    }

    var identifier: String {
        switch self {
        case .reply: MacMailIdentifiers.reply
        case .replyAll: MacMailIdentifiers.replyAll
        case .forward: MacMailIdentifiers.forward
        case .openOwn: MacMailIdentifiers.openOwn
        case .takeOut: MacMailIdentifiers.takeOut
        }
    }
}
