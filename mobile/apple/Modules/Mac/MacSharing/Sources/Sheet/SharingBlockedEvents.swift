import CoreKit
import MacKit
import SwiftUI

/// Why the last move of the project failed, and the events in the way when there are any.
struct SharingFailedRows: View {

    // MARK: - Dependencies
    let direction: ProjectTransferDirection
    let state: ProjectSharingState
    let open: (BlockingEvent) -> Void

    // MARK: - Body
    var body: some View {
        SharingNotice(Text(verbatim: ProjectTransferObstacle.macFailedText(direction, obstacle: state.obstacle)))
        if let reason = state.obstacle?.macReason(after: direction) {
            Text(verbatim: reason).fixedSize(horizontal: false, vertical: true)
            SharingBlockedEvents(events: state.obstacleEvents, open: open)
        }
    }
}

/// The events that stand in the way of sharing a project or of ending its sharing, one row each. A row is opened by
/// a click, or chosen with the arrow keys and opened with Return.
struct SharingBlockedEvents: View {

    // MARK: - Dependencies
    let events: [BlockingEvent]
    let open: (BlockingEvent) -> Void

    // MARK: - State
    @FocusState private var focused: String?

    // MARK: - Body
    var body: some View {
        ForEach(events, id: \.id) { event in
            Button { open(event) } label: { row(event) }
                .buttonStyle(.plain)
                .focusable()
                .focused($focused, equals: event.id)
                .onKeyPress(.return) {
                    open(event)
                    return .handled
                }
                .onKeyPress(.upArrow) { move(-1, from: event) }
                .onKeyPress(.downArrow) { move(1, from: event) }
                .defaultFocus($focused, events.first?.id)
                .accessibilityIdentifier(MacSharingIdentifiers.blockedEventPrefix + event.id)
        }
    }
}

// MARK: - Private
private extension SharingBlockedEvents {

    func row(_ event: BlockingEvent) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: event.name ?? String(localized: "sharing.event.untitled", bundle: .module))
                ForEach(details(event), id: \.self) { line in
                    Text(verbatim: line).font(MacTypography.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            Image(systemName: "chevron.right").foregroundStyle(.tertiary).accessibilityHidden(true)
        }
        .contentShape(Rectangle())
    }

    /// The day of the event and, where its calendar asks the person to sign in, the account.
    func details(_ event: BlockingEvent) -> [String] {
        [event.date.map(day), event.account].compactMap { $0 }
    }

    /// The day `YYYY-MM-DD` as the person writes dates, or as it is when it cannot be read.
    func day(_ iso: String) -> String {
        guard let date = try? Date.ISO8601FormatStyle().year().month().day().parse(iso) else { return iso }
        return date.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, timeZone: .gmt))
    }

    func move(_ steps: Int, from event: BlockingEvent) -> KeyPress.Result {
        guard let index = events.firstIndex(where: { $0.id == event.id }),
              events.indices.contains(index + steps) else { return .handled }
        focused = events[index + steps].id
        return .handled
    }
}
