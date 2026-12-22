import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The filters of a collection: a button that says how many are set, with a popover of the choices of every property
/// that can be filtered by, each with how many items hold it.
struct CollectionFilterButton: View {

    // MARK: - Dependencies
    let state: CollectionState
    let send: (CollectionAction) -> Void

    // MARK: - Body
    var body: some View {
        Button { send(.filter(.open)) } label: {
            HStack(spacing: 4) {
                Image(systemName: "line.3.horizontal.decrease")
                if state.activeFilterCount > 0 {
                    Text(verbatim: String(state.activeFilterCount)).font(.system(size: 11.5, weight: .semibold))
                }
            }
            .foregroundStyle(state.activeFilterCount > 0 ? AnyShapeStyle(Theme.Colors.appAccent) : AnyShapeStyle(.secondary))
        }
        .macHelp(Text("filter.button", bundle: .module))
        .accessibilityValue(Text(verbatim: state.activeFilterCount > 0 ? String(state.activeFilterCount) : ""))
        .accessibilityIdentifier(MacCollectionsIdentifiers.filter)
        .popover(isPresented: isOpen, arrowEdge: .bottom) {
            if let sheet = state.filterSheet {
                FilterPanel(sheet: sheet, hasFilters: state.activeFilterCount > 0, send: send)
            }
        }
    }

    private var isOpen: Binding<Bool> {
        Binding(get: { state.filterSheet != nil }, set: { if !$0 { send(.filter(.close)) } })
    }
}

private struct FilterPanel: View {

    // MARK: - Dependencies
    let sheet: FilterSheet
    let hasFilters: Bool
    let send: (CollectionAction) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("filter.title", bundle: .module).font(MacTypography.bodyStrong)
                Spacer()
                Button { send(.filter(.clearAll)) } label: { Text("filter.clear", bundle: .module) }
                    .buttonStyle(.macQuiet)
                    .opacity(hasFilters ? 1 : 0)
                    .disabled(!hasFilters)
                    .accessibilityIdentifier(MacCollectionsIdentifiers.filterClear)
            }
            .padding(.leading, 12)
            .padding(.trailing, 6)
            .frame(height: 38)
            Divider()
            content
        }
        .font(MacTypography.body)
        .frame(width: 290)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.filterPanel)
        .popoverContent()
    }
}

// MARK: - Subviews
private extension FilterPanel {

    @ViewBuilder var content: some View {
        if sheet.loading, sheet.groups.isEmpty {
            MacStatusView(.loading).frame(height: 160)
        } else if let failure = sheet.failure {
            MacStatusView(.failure(failure.kind) { send(.filter(.open)) }).frame(height: 180)
        } else if sheet.groups.isEmpty {
            Text("filter.empty", bundle: .module).foregroundStyle(.secondary).padding(16)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) { ForEach(sheet.groups) { group($0) } }
                    .padding(.vertical, 10)
            }
            .frame(maxHeight: 440)
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    func group(_ group: FilterGroup) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 6) {
                Image(systemName: group.kind.symbol).font(.system(size: 10.5))
                Text(verbatim: group.name).font(MacTypography.groupHeader)
                Spacer()
                if group.options.contains(where: \.selected) {
                    Button { send(.filter(.clear(propertyKey: group.propertyKey))) } label: {
                        Text("field.clear", bundle: .module).font(MacTypography.caption)
                    }
                    .buttonStyle(.plain)
                }
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 12)
            .padding(.bottom, 3)
            ForEach(group.options) { option in row(option, in: group) }
        }
    }

    func row(_ option: FilterOption, in group: FilterGroup) -> some View {
        EditorRow(isCurrent: false, action: { toggle(option, in: group) }) {
            CheckMark(isOn: option.selected)
            if let tint = Color(macHex: option.color) { Circle().fill(tint).frame(width: 8, height: 8) }
            Text(verbatim: label(of: option, in: group)).lineLimit(1)
            Spacer(minLength: 4)
            if let count = option.count {
                Text(verbatim: String(count)).foregroundStyle(.tertiary).monospacedDigit()
            }
        }
        .accessibilityAddTraits(option.selected ? .isSelected : [])
        .accessibilityIdentifier(MacCollectionsIdentifiers.filterOptionPrefix + group.propertyKey + "." + option.value)
    }

    func toggle(_ option: FilterOption, in group: FilterGroup) {
        send(.filter(
            group.kind == .date
                ? .toggleDate(propertyKey: group.propertyKey, preset: option.value)
                : .toggle(propertyKey: group.propertyKey, value: option.value)
        ))
    }

    /// A relative date is worded by the app, every other choice by the server in the person's language.
    func label(of option: FilterOption, in group: FilterGroup) -> String {
        group.kind == .date
            ? Bundle.module.localizedString(forKey: "datePreset.\(option.value)", value: option.label, table: nil)
            : option.label
    }
}
