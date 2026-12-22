import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The AI spend of a period: the total against the caps of the server, a bar per day or month, and what each model and
/// each kind of work cost. Prices are in US dollars as the providers charge them.
struct UsagePage: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<AiUsageState, AiUsageAction, Never>

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeAiUsage()))
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            periods
            content
        }
        .observing(store)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.usage)
    }
}

// MARK: - Subviews
private extension UsagePage {

    var state: AiUsageState { store.state }

    var periods: some View {
        ScrollViewReader { scroll in
            ScrollView(.horizontal) {
                HStack(spacing: 4) {
                    ForEach(state.periods, id: \.self) { period in
                        chip(period).id(period)
                    }
                }
            }
            .contentMargins(.horizontal, 20, for: .scrollContent)
            .scrollIndicators(.hidden)
            .onChange(of: state.periods, initial: true) { scroll.scrollTo(state.period, anchor: .center) }
        }
        .frame(maxWidth: SettingsForm<EmptyView>.width)
        .padding(.top, 8)
    }

    func chip(_ period: UsagePeriod) -> some View {
        let isSelected = period == state.period
        return Button { store.send(.selectPeriod(period)) } label: {
            Text(verbatim: UsageFormat.name(of: period))
                .fontWeight(isSelected ? .medium : .regular)
                .foregroundStyle(isSelected ? .primary : .secondary)
                .padding(.horizontal, 10)
                .frame(height: 26)
                .macRow(isSelected: isSelected)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacSettingsIdentifiers.usagePeriodPrefix + period.identifier)
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .content:
            SettingsForm {
                Section {
                    VStack(spacing: 10) {
                        summary
                        UsageChart(points: state.points, picked: state.picked, dailyCap: state.caps?.dailyUsd) {
                            store.send(.pickPoint($0))
                        }
                    }
                    .padding(.vertical, 4)
                }
                if !state.models.isEmpty { models }
                if !state.operations.isEmpty { operations }
                Section {} footer: { SettingsFooter("usage.footer") }
            }
        }
    }

    var summary: some View {
        HStack(alignment: .top, spacing: 24) {
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: totalTitle).font(MacTypography.caption).foregroundStyle(.secondary)
                Text(verbatim: AccountFormat.usd(state.totalUsd))
                    .font(.system(size: 26, weight: .semibold))
                    .accessibilityIdentifier(MacSettingsIdentifiers.usageTotal)
                if state.estimated {
                    Text("usage.estimated", bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
            if case .month = state.period, let cap = state.caps?.monthlyUsd, cap > 0 {
                VStack(alignment: .trailing, spacing: 6) {
                    Text(verbatim: SettingsWords.text(
                        "usage.budget", AccountFormat.usd(state.totalUsd), AccountFormat.usd(cap)
                    ))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    UsageBar(share: state.totalUsd / cap, isWarning: state.totalUsd >= cap).frame(width: 180)
                }
                .padding(.top, 3)
                .accessibilityElement(children: .combine)
            }
        }
    }

    var totalTitle: String {
        switch state.period {
        case .week: String(localized: "usage.total.week", bundle: .module)
        case .all:
            SettingsWords.text("usage.total.all", state.accountStartedAt.flatMap { AccountFormat.day($0) } ?? "")
        case .month(let month): UsageFormat.month(month)
        }
    }

    var models: some View {
        Section {
            let top = state.models.map(\.costUsd).max() ?? 0
            ForEach(Array(state.models.enumerated()), id: \.offset) { _, model in
                UsageRow(
                    name: model.name,
                    detail: [String(localized: "usage.calls \(model.callCount)", bundle: .module),
                             UsageFormat.amount(of: model)].compactMap { $0 }.joined(separator: " · "),
                    share: top > 0 ? model.costUsd / top : 0,
                    cost: model.costUsd
                )
            }
        } header: {
            Text("usage.section.models", bundle: .module)
        }
    }

    var operations: some View {
        Section {
            ForEach(Array(state.operations.enumerated()), id: \.offset) { _, operation in
                UsageRow(
                    name: operation.label,
                    detail: [UsageFormat.percent(operation.share),
                             String(localized: "usage.calls \(operation.callCount)", bundle: .module)]
                        .joined(separator: " · "),
                    share: operation.share,
                    cost: operation.costUsd
                )
            }
        } header: {
            Text("usage.section.operations", bundle: .module)
        }
    }
}

/// What one model or one kind of work cost, with its part of the whole as a bar.
private struct UsageRow: View {

    // MARK: - Dependencies
    let name: String
    let detail: String
    let share: Double
    let cost: Double

    // MARK: - Body
    var body: some View {
        HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: name).lineLimit(1).help(name)
                Text(verbatim: detail).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            UsageBar(share: share).frame(width: 150)
            Text(verbatim: AccountFormat.usd(cost)).monospacedDigit().frame(width: 58, alignment: .trailing)
        }
        .accessibilityElement(children: .combine)
    }
}

/// A thin bar filled to `share`, a fraction of its width.
private struct UsageBar: View {

    // MARK: - Dependencies
    let share: Double
    var isWarning = false

    // MARK: - Body
    var body: some View {
        GeometryReader { geometry in
            Capsule().fill(.primary.opacity(0.08))
            Capsule()
                .fill(isWarning ? Theme.Colors.destructive : Theme.Colors.appAccent)
                .frame(width: max(5, geometry.size.width * min(max(share, 0), 1)))
        }
        .frame(height: 5)
        .accessibilityHidden(true)
    }
}

// MARK: - Identifier
private extension UsagePeriod {

    var identifier: String {
        switch self {
        case .week: "week"
        case .all: "all"
        case .month(let month): month
        }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.aiUsage = {
        ScriptedAiUsageScreenModel(state: AiUsageState(
            phase: .content, periods: [.week, .all, .month("2026-10")], totalUsd: 24.12,
            points: (1...7).map { UsagePointItem(key: "2026-10-0\($0)", costUsd: Double($0)) },
            models: [UsageModelItem(
                name: "Claude Sonnet", costUsd: 14, callCount: 820, inputTokens: 3_000_000, outputTokens: 900_000,
                audioSeconds: nil
            )],
            operations: [UsageOperationItem(label: "Semp chat", costUsd: 15, share: 0.62, callCount: 900)],
            caps: UsageCaps(dailyUsd: 5, monthlyUsd: 40, exhausted: false)
        ))
    }
    return UsagePage(models: models).frame(width: 600, height: 640)
}
