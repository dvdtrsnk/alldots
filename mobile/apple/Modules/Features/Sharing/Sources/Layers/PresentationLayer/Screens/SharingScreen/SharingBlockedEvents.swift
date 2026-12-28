import CoreKit
import DesignSystem
import SwiftUI

/// The events that stand in the way of sharing a project or of ending its sharing, one row each; a tapped row opens
/// the event.
struct SharingBlockedEvents: View {

    // MARK: - Dependencies
    let events: [BlockingEvent]
    let open: (BlockingEvent) -> Void

    // MARK: - Body
    var body: some View {
        ForEach(events, id: \.id) { event in
            Button { open(event) } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: Self.name(event))
                        ForEach(Self.details(event), id: \.self) { line in
                            Text(verbatim: line).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
                        }
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary)
                }
                .contentShape(Rectangle())
            }
            .foregroundStyle(.primary)
            .accessibilityIdentifier(SharingIdentifiers.blockedEventPrefix + event.id)
        }
    }

    static func name(_ event: BlockingEvent, bundle: Bundle = .module) -> String {
        event.name ?? String(localized: "sharing.event.untitled", bundle: bundle)
    }

    /// The day of the event and, where its calendar asks the person to sign in, the account.
    static func details(_ event: BlockingEvent) -> [String] {
        [event.date.map(day), event.account].compactMap { $0 }
    }

    /// The day `YYYY-MM-DD` as the person writes dates, or as it is when it cannot be read.
    static func day(_ iso: String) -> String {
        let style = Date.ISO8601FormatStyle().year().month().day()
        guard let date = try? style.parse(iso) else { return iso }
        return date.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, timeZone: .gmt))
    }
}

/// Why the last move of the project failed, with the events in the way when there are any.
struct SharingFailedSection: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: SharingViewModel
    let direction: ProjectTransferDirection

    // MARK: - Body
    var body: some View {
        Section {
            WarningRow(
                text: Text(verbatim: Self.text(direction, obstacle: viewModel.state.obstacle)),
                identifier: direction == .share ? SharingIdentifiers.failedShare : SharingIdentifiers.failedReturn
            )
            if let block = viewModel.state.obstacle?.block {
                Text(verbatim: block.message(after: direction))
                    .accessibilityIdentifier(SharingIdentifiers.blocked)
                SharingBlockedEvents(events: viewModel.state.obstacleEvents) { viewModel.open($0) }
            }
        }
    }

    static func text(
        _ direction: ProjectTransferDirection,
        obstacle: ProjectTransferObstacle?,
        bundle: Bundle = .module
    ) -> String {
        switch (obstacle, direction) {
        case (.storageFull, _): String(localized: "sharing.failed.storageFull", bundle: bundle)
        case (.eventsNotSaved, .share), (.calendarSignIn, .share):
            String(localized: "sharing.failed.share.events", bundle: bundle)
        case (.eventsNotSaved, .return), (.calendarSignIn, .return):
            String(localized: "sharing.failed.return.events", bundle: bundle)
        case (nil, .share): String(localized: "sharing.failed.share", bundle: bundle)
        case (nil, .return): String(localized: "sharing.failed.return", bundle: bundle)
        }
    }
}
