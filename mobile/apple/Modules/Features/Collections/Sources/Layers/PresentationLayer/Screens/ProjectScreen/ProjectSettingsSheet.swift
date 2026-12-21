import CoreKit
import DesignSystem
import SwiftUI

/// The settings of a project: its status, its deadline (which a long-term project does not have), its tags, chosen
/// on a sheet of their own, whether it is pinned to the overview, and the entries to its mail signals and to Semp's
/// settings in the project, which open on the project's stack once the sheet is closed.
struct ProjectSettingsSheet: View {

    // MARK: - Dependencies
    let state: ItemState
    let send: (ItemAction) -> Void
    let close: () -> Void
    let openMailSignals: () -> Void
    let openAgent: () -> Void

    // MARK: - State
    @State private var isChoosingTags = false
    @Environment(\.spaceControls)
    private var controls

    // MARK: - Body
    var body: some View {
        NavigationStack {
            Form {
                statusSection
                deadlineSection
                tagsSection
                pinnedSection
                if controls.showsPersonalFeatures {
                    mailSignalsSection
                    agentSection
                }
            }
            .clearsFloatingControls()
            .sheet(isPresented: $isChoosingTags) {
                if let tags = field("tags") {
                    ProjectTagsSheet(
                        tags: tags,
                        swatches: state.swatches,
                        saving: state.saving,
                        failure: state.choiceFailure,
                        send: send
                    )
                }
            }
            .navigationTitle(Text("project.settings", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(action: close) { Text("project.settings.done", bundle: .module) }
                        .accessibilityIdentifier(CollectionsIdentifiers.projectSettingsDone)
                }
            }
        }
        .closeOfferAlert(state.project, send: send)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(CollectionsIdentifiers.projectSettings + ".sheet")
    }

    // MARK: - Methods
    /// The project's tags as the row shows them, "#Client #Home"; nothing while it has none.
    static func summary(of tags: FieldView) -> String {
        guard case .choices(let options) = tags.content else { return "" }
        return options.map { "#" + $0.label }.joined(separator: " ")
    }

    /// The refusal of the last write of the project's tags, shown under the Tags row: setting the chosen tags fails as
    /// a write, changing a tag itself as a choice, and either can arrive after the tags sheet closed.
    static func tagsFailure(in state: ItemState, propertyKey: String) -> ItemWriteFailure? {
        [state.writeFailure, state.choiceFailure].compactMap { $0 }.first { $0.propertyKey == propertyKey }
    }
}

// MARK: - Sections
private extension ProjectSettingsSheet {

    @ViewBuilder var statusSection: some View {
        if let status = field("status") {
            Section(status.name) {
                ForEach(status.options, id: \.key) { option in
                    Button { send(.edit(.setChoices(propertyKey: status.propertyKey, keys: [option.key]))) } label: {
                        HStack {
                            Circle()
                                .fill(Color(hex: option.color) ?? Theme.Colors.secondaryText)
                                .frame(width: 10, height: 10)
                            Text(option.label)
                            Spacer()
                            if selectedStatus == option.key {
                                Image(systemName: "checkmark").foregroundStyle(Theme.Colors.accent)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .listRowButton()
                    .foregroundStyle(.primary)
                    .disabled(!status.editable)
                    .accessibilityAddTraits(selectedStatus == option.key ? .isSelected : [])
                    .accessibilityIdentifier(CollectionsIdentifiers.projectStatusPrefix + option.key)
                }
            }
        }
    }

    @ViewBuilder var deadlineSection: some View {
        if let date = field("date") {
            Section(date.name) {
                if selectedStatus == "longTerm" {
                    Text("project.deadline.none", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                } else {
                    FieldRowView(field: date, fields: state.fields, format: FieldFormat(), send: send)
                }
            }
        }
    }

    @ViewBuilder var tagsSection: some View {
        if let tags = field("tags") {
            Section {
                Button { isChoosingTags = true } label: {
                    HStack(spacing: Theme.Spacing.small) {
                        Label {
                            Text(verbatim: tags.name)
                        } icon: {
                            Image(systemName: "number").foregroundStyle(Theme.Colors.secondaryText)
                        }
                        Spacer(minLength: Theme.Spacing.small)
                        Text(verbatim: Self.summary(of: tags))
                            .foregroundStyle(Theme.Colors.secondaryText)
                            .lineLimit(1)
                        Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary)
                    }
                    .contentShape(Rectangle())
                }
                .listRowButton()
                .foregroundStyle(.primary)
                .disabled(!tags.editable)
                .accessibilityIdentifier(CollectionsIdentifiers.projectSettingsTags)
            } footer: {
                if let failure = Self.tagsFailure(in: state, propertyKey: tags.propertyKey) {
                    Text(FailureKind.message(for: failure.kind)).foregroundStyle(Theme.Colors.destructive)
                }
            }
        }
    }

    @ViewBuilder var pinnedSection: some View {
        if let pinned = field("pinned") {
            Section {
                FieldRowView(field: pinned, fields: state.fields, format: FieldFormat(), send: send)
            } footer: {
                Text("project.pinned.footer", bundle: .module)
            }
        }
    }

    var mailSignalsSection: some View {
        Section {
            Button(action: openMailSignals) {
                HStack {
                    Label { Text("project.settings.mailSignals", bundle: .module) } icon: {
                        Image(systemName: "envelope.badge")
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary)
                }
                .contentShape(Rectangle())
            }
            .listRowButton()
            .foregroundStyle(.primary)
            .accessibilityIdentifier(CollectionsIdentifiers.projectMailSignals)
        } footer: {
            Text("project.settings.mailSignals.footer", bundle: .module)
        }
    }

    var agentSection: some View {
        Section {
            Button(action: openAgent) {
                HStack {
                    Label { Text("project.agent", bundle: .module) } icon: { Image(systemName: "sparkles") }
                    Spacer()
                    Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary)
                }
                .contentShape(Rectangle())
            }
            .listRowButton()
            .foregroundStyle(.primary)
            .accessibilityIdentifier(CollectionsIdentifiers.projectAgent)
        }
    }

    var selectedStatus: String? {
        if case .choices(let options) = field("status")?.content { options.first?.key } else { nil }
    }

    func field(_ key: String) -> FieldView? {
        state.fields.first { $0.propertyKey == key }
    }
}
