import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Lines
/// What the Podrobnosti sheet of a space event says about the calendar it is synced with.
enum ItemBindingLine: Equatable {

    /// The provider of the calendar deleted or cancelled the event.
    case cancelled
    /// The event is synced with the calendar of a member, `nil` when the members of the space could not be named.
    case synced(name: String?)
    /// A copy of the event is in the calendar of a member.
    case observed(name: String?)
    /// The calendar of a member holds their invitation to the event.
    case invited(name: String?)
    /// The event no longer follows a calendar.
    case ended
    /// Only the member whose calendar it is synced with may change its content.
    case readOnly(name: String?)
}

// MARK: - State
extension ItemDetailsState {

    /// The lines of the binding section, none for an event that has nothing to say. A member who only reads the space
    /// is told so by the read-only notice and not once more here.
    var bindingLines: [ItemBindingLine] {
        var lines: [ItemBindingLine] = []
        if cancelled { lines.append(.cancelled) }
        for binding in bindings {
            let name = binding.member?.name
            switch binding.role {
            case .sourceOfTruth: lines.append(.synced(name: name))
            case .observer: lines.append(.observed(name: name))
            case .attendee: lines.append(.invited(name: name))
            }
        }
        if bindingEnded { lines.append(.ended) }
        if bindingReadOnly && !readOnly {
            lines.append(.readOnly(name: bindings.first { $0.role == .sourceOfTruth }?.member?.name))
        }
        return lines
    }

    /// Whether the sheet tells the person that a change failed: a failed one, or one the server refused because the
    /// event is synced with another member's calendar.
    var showsNotice: Bool { notice != nil || bindingRefused }
}

// MARK: - Section
extension ItemDetailsScreen {

    /// The calendar the event is synced with, that it no longer syncs or that the provider cancelled it.
    @ViewBuilder var bindingSection: some View {
        let lines = state.bindingLines
        if !lines.isEmpty {
            Section {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Label { Text(line.text) } icon: { Image(systemName: line.symbol) }
                        .font(.footnote)
                        .foregroundStyle(line.tint)
                        .accessibilityIdentifier(line.identifier)
                }
            }
        }
    }
}

// MARK: - Copy
extension ItemBindingLine {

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

    var identifier: String {
        switch self {
        case .cancelled: TasksIdentifiers.bindingCancelled
        case .synced: TasksIdentifiers.bindingSynced
        case .observed: TasksIdentifiers.bindingObserver
        case .invited: TasksIdentifiers.bindingAttendee
        case .ended: TasksIdentifiers.bindingEnded
        case .readOnly: TasksIdentifiers.bindingReadOnly
        }
    }
}
