import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The choices of the values a person has of their own on an event of a shared project.
enum OwnValues {

    /// The minutes before an event's start an alert is offered at, shortest first.
    static let alertChoices = [0, 5, 10, 15, 30, 60, 120, 1_440, 2_880]

    /// The minutes of travel offered, shortest first.
    static let travelChoices = [5, 10, 15, 30, 45, 60, 90, 120]

    /// `choices` with the value held now, when it is none of them, so the menu can still show it.
    static func choices(_ choices: [Int], including current: Int?) -> [Int] {
        guard let current, !choices.contains(current) else { return choices }
        return (choices + [current]).sorted()
    }

    /// A length of time as the person reads it: "15 minutes", "2 hours", "1 day".
    static func duration(_ minutes: Int) -> String {
        Duration.seconds(minutes * 60).formatted(.units(allowed: [.days, .hours, .minutes], width: .wide))
    }

    static func alertTitle(_ minutes: Int?) -> String {
        guard let minutes else { return String(localized: "details.own.none", bundle: .module) }
        return minutes == 0 ? String(localized: "details.own.alert.atStart", bundle: .module) : duration(minutes)
    }

    static func travelTitle(_ minutes: Int?) -> String {
        minutes.map(duration) ?? String(localized: "details.own.none", bundle: .module)
    }

    static func responseTitle(_ response: EventResponse?) -> String {
        switch response {
        case nil: String(localized: "details.own.response.none", bundle: .module)
        case .accepted: String(localized: "details.own.response.accepted", bundle: .module)
        case .tentative: String(localized: "details.own.response.tentative", bundle: .module)
        case .declined: String(localized: "details.own.response.declined", bundle: .module)
        }
    }
}

// MARK: - Own values
extension ItemDetailsPage {

    /// What only this person sees of an item of a shared project. It stays usable for one who only reads the project.
    @ViewBuilder var ownRows: some View {
        if spaceId != nil {
            if let inMyDay = state.inMyDay { myDay(inMyDay) }
            if isEvent { ownEventRows }
            if state.ownValuesOfSeries { HintText(text: Text("details.own.wholeSeries", bundle: .module)) }
        }
    }

    @ViewBuilder private func myDay(_ isIn: Bool) -> some View {
        PropertyRow(title: "details.inMyDay", symbol: "sun.max", tint: .orange) {
            PropertySwitch(
                isOn: Binding(get: { isIn }, set: { send(.setInMyDay($0)) }),
                label: Text("details.inMyDay", bundle: .module),
                identifier: MacTasksIdentifiers.detailsInMyDay
            )
        }
        hint(Text("details.inMyDay.footer", bundle: .module))
    }

    @ViewBuilder private var ownEventRows: some View {
        DetailSectionHeader(title: Text("details.own.footer", bundle: .module), trailing: { EmptyView() })
            .padding(.top, 12)
        PropertyRow(title: "details.own.alert", symbol: "bell", tint: .orange) {
            minutesMenu(
                state.alertMinutes,
                choices: OwnValues.alertChoices,
                title: OwnValues.alertTitle,
                identifier: MacTasksIdentifiers.detailsOwnAlert
            ) { send(.setAlert($0)) }
        }
        PropertyRow(title: "details.own.travel", symbol: "car", tint: .blue) {
            minutesMenu(
                state.travelMinutes,
                choices: OwnValues.travelChoices,
                title: OwnValues.travelTitle,
                identifier: MacTasksIdentifiers.detailsOwnTravel
            ) { send(.setTravel($0)) }
        }
        PropertyRow(title: "details.own.response", symbol: "envelope.open", tint: .green) {
            ValueMenu(title: OwnValues.responseTitle(state.response), identifier: MacTasksIdentifiers.detailsOwnResponse) {
                Picker(selection: Binding(get: { state.response }, set: { send(.setResponse($0)) })) {
                    Text(verbatim: OwnValues.responseTitle(nil)).tag(EventResponse?.none)
                    ForEach(EventResponse.allCases, id: \.self) { response in
                        Text(verbatim: OwnValues.responseTitle(response)).tag(EventResponse?.some(response))
                    }
                } label: {
                    Text("details.own.response", bundle: .module)
                }
                .labelsHidden()
                .pickerStyle(.inline)
            }
        }
        if state.responseGoesToCalendar { hint(Text("details.own.response.viaCalendar", bundle: .module)) }
        PropertyRow(title: "details.own.note", symbol: "lock.doc", tint: .gray) { privateNote }
    }

    private func minutesMenu(
        _ current: Int?,
        choices: [Int],
        title: @escaping (Int?) -> String,
        identifier: String,
        set: @escaping (Int?) -> Void
    ) -> some View {
        ValueMenu(title: title(current), identifier: identifier) {
            Picker(selection: Binding(get: { current }, set: set)) {
                Text(verbatim: title(nil)).tag(Int?.none)
                ForEach(OwnValues.choices(choices, including: current), id: \.self) { minutes in
                    Text(verbatim: title(minutes)).tag(Int?.some(minutes))
                }
            } label: {
                Text(verbatim: title(current))
            }
            .labelsHidden()
            .pickerStyle(.inline)
        }
    }

    private var privateNote: some View {
        WritingField(
            text: typed(.privateNote),
            placeholder: String(localized: "details.own.notePlaceholder", bundle: .module),
            isFocused: $noteHasFocus,
            keys: .init(onEscape: {
                session.cancel(.privateNote)
                noteHasFocus = false
            }),
            identifier: MacTasksIdentifiers.detailsOwnNote
        )
        .padding(.horizontal, 7)
        .padding(.vertical, 5)
        .macRow(isSelected: noteHasFocus)
    }
}

/// A value picked from a menu.
struct ValueMenu<Content: View>: View {

    // MARK: - Dependencies
    let title: String
    let identifier: String
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        Menu {
            content
        } label: {
            Text(verbatim: title)
                .padding(.horizontal, 7)
                .frame(minHeight: 26)
                .macRow()
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityIdentifier(identifier)
    }
}
