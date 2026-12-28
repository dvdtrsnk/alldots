import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// What the details of an item of a shared project say about the calendar it is synced with.
enum ItemBindingLine: Equatable {

    /// The provider of the calendar deleted or cancelled the event.
    case cancelled
    /// The event is synced with the calendar of a person, `nil` when the people of the project could not be named.
    case synced(name: String?)
    /// A copy of the event is in the calendar of a person.
    case observed(name: String?)
    /// The calendar of a person holds their invitation to the event.
    case invited(name: String?)
    /// The event no longer follows a calendar.
    case ended
    /// Only the person whose calendar it is synced with may change its content.
    case readOnly(name: String?)

    /// The lines of an event, none for one that has nothing to say. A person who only reads the project is told so
    /// under the title and not once more here.
    static func lines(of state: ItemDetailsState) -> [ItemBindingLine] {
        var lines: [ItemBindingLine] = []
        if state.cancelled { lines.append(.cancelled) }
        for binding in state.bindings {
            let name = binding.member?.name
            switch binding.role {
            case .sourceOfTruth: lines.append(.synced(name: name))
            case .observer: lines.append(.observed(name: name))
            case .attendee: lines.append(.invited(name: name))
            }
        }
        if state.bindingEnded { lines.append(.ended) }
        // An event whose calendar decides says why below its time.
        if state.bindingReadOnly && !state.readOnly && state.calendarLock == nil {
            lines.append(.readOnly(name: state.bindings.first { $0.role == .sourceOfTruth }?.member?.name))
        }
        return lines
    }

    var text: String {
        switch self {
        case .cancelled: String(localized: "details.binding.cancelled", bundle: .module)
        case .synced(let name):
            name.map {
                String(format: String(localized: "details.binding.synced", bundle: .module), locale: .current, $0)
            } ?? String(localized: "details.binding.syncedUnnamed", bundle: .module)
        case .observed(let name):
            name.map {
                String(format: String(localized: "details.binding.observer", bundle: .module), locale: .current, $0)
            } ?? String(localized: "details.binding.observerUnnamed", bundle: .module)
        case .invited(let name):
            name.map {
                String(format: String(localized: "details.binding.attendee", bundle: .module), locale: .current, $0)
            } ?? String(localized: "details.binding.attendeeUnnamed", bundle: .module)
        case .ended: String(localized: "details.binding.ended", bundle: .module)
        case .readOnly(let name):
            name.map {
                String(format: String(localized: "details.binding.readOnly", bundle: .module), locale: .current, $0)
            } ?? String(localized: "details.binding.readOnlyUnnamed", bundle: .module)
        }
    }

    var symbol: String {
        switch self {
        case .cancelled: "xmark.circle"
        case .synced: "arrow.triangle.2.circlepath"
        case .observed: "calendar"
        case .invited: "envelope"
        case .ended: "link.badge.plus"
        case .readOnly: "lock"
        }
    }

    var tint: Color {
        switch self {
        case .cancelled: Color.red
        case .synced, .observed, .invited, .ended, .readOnly: Theme.Colors.secondaryText
        }
    }
}

// MARK: - Shared project
extension ItemDetailsPage {

    /// What stands under the title of an item the person only reads, and of one of a shared project.
    @ViewBuilder var sharedNotices: some View {
        if state.readOnly {
            Text("project.readOnly", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .padding(.top, 6)
                .accessibilityIdentifier(MacTasksIdentifiers.detailsReadOnly)
        }
        if spaceId != nil {
            ForEach(Array(ItemBindingLine.lines(of: state).enumerated()), id: \.offset) { _, line in
                Label { Text(verbatim: line.text) } icon: { Image(systemName: line.symbol) }
                    .font(MacTypography.caption)
                    .foregroundStyle(line.tint)
                    .padding(.top, 6)
            }
        }
    }

    /// The days and times of an item of a shared project are in the zone of the project.
    @ViewBuilder var zoneLine: some View {
        if spaceId != nil, let zone = state.timezone {
            caption(String(
                format: String(localized: "details.timesInZone", bundle: .module),
                locale: .current,
                TimeZone(identifier: zone)?.localizedName(for: .generic, locale: .current) ?? zone
            ))
        }
    }

    @ViewBuilder var attributionLines: some View {
        if spaceId != nil {
            VStack(alignment: .leading, spacing: 2) {
                if let text = MemberWords.createdBy(state.attribution) { caption(text) }
                if let text = MemberWords.lastChangedBy(state.attribution) { caption(text) }
            }
            .padding(.top, 20)
        }
    }

    func caption(_ text: String) -> some View {
        Text(verbatim: text).font(MacTypography.caption).foregroundStyle(.secondary)
    }
}
