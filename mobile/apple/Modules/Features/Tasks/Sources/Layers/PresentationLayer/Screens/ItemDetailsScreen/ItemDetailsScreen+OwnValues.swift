import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Own values
extension ItemDetailsScreen {

    /// The member's own alert, travel time, answer and private note on an event of a space. Only the member sees and
    /// writes them, so a member who can only read the space keeps every one of them enabled.
    var ownValuesSection: some View {
        Section {
            minutesPicker(
                MinutesRow(
                    title: "details.own.alert",
                    symbol: "bell",
                    tint: .orange,
                    choices: OwnValues.choices(OwnValues.alertChoices, including: state.alertMinutes),
                    selected: state.alertMinutes,
                    identifier: TasksIdentifiers.ownAlert
                )
            ) { viewModel.send(.setAlert($0)) }
            minutesPicker(
                MinutesRow(
                    title: "details.own.travel",
                    symbol: "car",
                    tint: .blue,
                    choices: OwnValues.choices(OwnValues.travelChoices, including: state.travelMinutes),
                    selected: state.travelMinutes,
                    identifier: TasksIdentifiers.ownTravel
                )
            ) { viewModel.send(.setTravel($0)) }
            responsePicker
            TextField(text: text(.privateNote), axis: .vertical) {
                Text("details.own.notePlaceholder", bundle: .module)
            }
            .focused($focus, equals: .privateNote)
            .accessibilityLabel(Text("details.own.note", bundle: .module))
            .accessibilityIdentifier(TasksIdentifiers.ownNote)
        } footer: {
            ownFooter("details.own.footer")
        }
    }

    /// Whether the item of a space is in the member's day. Only the member sees and sets it, so a member who can
    /// only read the space keeps it enabled.
    @ViewBuilder var inMyDaySection: some View {
        if let inMyDay = state.inMyDay {
            Section {
                Toggle(isOn: Binding(get: { inMyDay }, set: { viewModel.send(.setInMyDay($0)) })) {
                    rowLabel("details.inMyDay", symbol: "sun.max", tint: .orange)
                }
                .accessibilityIdentifier(TasksIdentifiers.inMyDay)
            } footer: {
                ownFooter("details.inMyDay.footer")
            }
        }
    }

    /// What a section of the member's own values says under it: `key`, and that they cover the series when they do.
    private func ownFooter(_ key: LocalizedStringKey) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            Text(key, bundle: .module)
            if state.ownValuesOfSeries { Text("details.own.wholeSeries", bundle: .module) }
        }
    }

    private struct MinutesRow {
        let title: LocalizedStringKey
        let symbol: String
        let tint: Color
        let choices: [Int]
        let selected: Int?
        let identifier: String
    }

    private func minutesPicker(_ row: MinutesRow, send: @escaping (Int?) -> Void) -> some View {
        Picker(selection: Binding(get: { row.selected }, set: send)) {
            Text("details.own.none", bundle: .module).tag(Int?.none)
            ForEach(row.choices, id: \.self) { minutes in
                minutesLabel(minutes).tag(Int?.some(minutes))
            }
        } label: {
            rowLabel(row.title, symbol: row.symbol, tint: row.tint)
        }
        .accessibilityIdentifier(row.identifier)
    }

    /// "At time of event" for no lead, else the length of time as the person reads it.
    @ViewBuilder
    private func minutesLabel(_ minutes: Int) -> some View {
        if minutes == 0 {
            Text("details.own.alert.atStart", bundle: .module)
        } else {
            Text(verbatim: OwnValues.duration(minutes))
        }
    }

    private func answerLabel(_ response: EventResponse?) -> some View {
        Text(LocalizedStringKey(OwnValues.titleKey(response)), bundle: .module)
    }

    private var responsePicker: some View {
        Picker(selection: Binding(get: { state.response }, set: { viewModel.send(.setResponse($0)) })) {
            answerLabel(nil).tag(EventResponse?.none)
            ForEach(EventResponse.allCases, id: \.self) { response in
                answerLabel(response).tag(EventResponse?.some(response))
            }
        } label: {
            rowLabel(
                "details.own.response",
                symbol: "person.crop.circle.badge.questionmark",
                tint: .green,
                detail: state.responseGoesToCalendar
                    ? String(localized: "details.own.response.viaCalendar", bundle: .module) : nil
            )
        }
        .accessibilityIdentifier(TasksIdentifiers.ownResponse)
    }
}

// MARK: - Preview
#Preview("Space event") {
    ItemDetailsScreen(
        viewModel: ItemDetailsViewModel(model: ScriptedItemDetailsScreenModel(state: .previewSpaceEvent)),
        makeNote: ItemDetailsState.previewNote,
        makeInvitees: ItemDetailsState.previewInvitees,
        makeMembers: ItemDetailsState.previewMembers
    )
}
