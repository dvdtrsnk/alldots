import CoreKit
import Foundation

/// What the alert about a move says: the question before it, why it did not happen, or that it is being prepared.
/// `asks` is `true` for the question only. There is nothing to say about a move that is under way or done.
public struct ItemMoveText: Equatable {

    public let title: String
    public let message: String
    public let asks: Bool

    public init?(_ move: ItemMoveView) {
        if move.working { return nil }
        if let offer = move.offer {
            self.init(title: Self.question(offer), message: Self.consequences(offer), asks: true)
        } else if let refusal = move.refusal {
            self.init(title: Self.failed, message: Self.sentence(refusal, events: move.events), asks: false)
        } else if let failure = move.failure {
            self.init(title: Self.failed, message: Self.sentence(failure), asks: false)
        } else if move.preparing {
            self.init(
                title: String(localized: "itemMove.preparing.title", bundle: .module),
                message: String(localized: "itemMove.preparing.message", bundle: .module),
                asks: false
            )
        } else {
            return nil
        }
    }

    private init(title: String, message: String, asks: Bool) {
        self.title = title
        self.message = message
        self.asks = asks
    }

    // MARK: - Question
    private static func question(_ offer: ItemMoveOffer) -> String {
        guard let project = offer.projectTitle else {
            return String(localized: "itemMove.title.none", bundle: .module)
        }
        return String(localized: "itemMove.title.project \(named(project))", bundle: .module)
    }

    private static func consequences(_ offer: ItemMoveOffer) -> String {
        let item = named(offer.title)
        let project = named(offer.projectTitle ?? "")
        var lines = [audience(offer.audience, item: item, project: project)]
        guard let contents = offer.contents else { return lines.joined(separator: "\n") }
        if contents.shared.subprojects > 0 {
            lines.append(String(localized: "itemMove.subprojects", bundle: .module))
        }
        let copied = contents.copied.people + contents.copied.companies
        if copied > 0 {
            lines.append(String(localized: "itemMove.copied \(copied)", bundle: .module))
        }
        if contents.copied.healthRecords > 0 {
            lines.append(String(localized: "itemMove.health \(contents.copied.healthRecords)", bundle: .module))
        }
        if contents.shared.mailThreads > 0 {
            lines.append(String(localized: "itemMove.mail", bundle: .module))
        }
        if contents.shared.lockedEvents > 0 {
            lines.append(String(localized: "itemMove.locked", bundle: .module))
        }
        if !contents.staysYours.links.isEmpty {
            lines.append(String(localized: "itemMove.links", bundle: .module))
        }
        return lines.joined(separator: "\n")
    }

    private static func audience(_ audience: ItemMoveAudience, item: String, project: String) -> String {
        switch audience {
        case .othersSee: String(localized: "itemMove.see \(item) \(project)", bundle: .module)
        case .othersLose: String(localized: "itemMove.lose \(item)", bundle: .module)
        case .othersChange: String(localized: "itemMove.change \(item) \(project)", bundle: .module)
        }
    }

    private static func named(_ title: String) -> String {
        title.isEmpty ? String(localized: "itemMove.untitled", bundle: .module) : title
    }

    // MARK: - Refusals and failures
    private static var failed: String { String(localized: "itemMove.failed", bundle: .module) }

    private static func sentence(_ refusal: ItemMoveRefusal, events: [BlockingEvent]) -> String {
        let names = names(of: events)
        return switch refusal {
        case .notFound: String(localized: "itemMove.refusal.notFound", bundle: .module)
        case .readOnly: String(localized: "itemMove.refusal.readOnly", bundle: .module)
        case .ownerRequired: String(localized: "itemMove.refusal.ownerRequired", bundle: .module)
        case .projectShared: String(localized: "itemMove.refusal.projectShared", bundle: .module)
        case .transferRunning: String(localized: "itemMove.refusal.transferRunning", bundle: .module)
        case .eventsNotSaved: String(localized: "itemMove.refusal.eventsNotSaved \(names)", bundle: .module)
        case .calendarSignIn: String(localized: "itemMove.refusal.calendarSignIn \(names)", bundle: .module)
        }
    }

    private static func names(of events: [BlockingEvent]) -> String {
        events
            .map { $0.name ?? String(localized: "itemMove.event.untitled", bundle: .module) }
            .formatted(.list(type: .and))
    }

    private static func sentence(_ failure: FailureKind) -> String {
        switch failure {
        case .unavailable: String(localized: "failure.unavailable", bundle: .module)
        case .invalidData: String(localized: "failure.invalidData", bundle: .module)
        case .unauthorized: String(localized: "failure.unauthorized", bundle: .module)
        case .notFound: String(localized: "failure.notFound", bundle: .module)
        case .rejected: String(localized: "failure.rejected", bundle: .module)
        }
    }
}
