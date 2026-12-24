import Charts
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The spend as a bar for each day or month. The bar under the pointer, or the one clicked, tells its price and the
/// others dim. A day's cap is a line when a bar comes near it.
struct UsageChart: View {

    // MARK: - Dependencies
    let points: [UsagePointItem]
    /// The bar the person clicked.
    let picked: Int?
    let dailyCap: Double?
    let pick: (Int) -> Void
    @State private var hovered: Int?

    // MARK: - Body
    var body: some View {
        Chart {
            ForEach(Array(points.enumerated()), id: \.element.key) { index, point in
                BarMark(
                    x: .value("day", point.key), y: .value("usd", point.costUsd), width: Self.width(of: points.count)
                )
                    .cornerRadius(3)
                    .foregroundStyle(Theme.Colors.appAccent.opacity(shown == nil || shown == index ? 1 : 0.35))
                    .accessibilityLabel(Text(verbatim: UsageFormat.label(of: point.key)))
                    .accessibilityValue(Text(verbatim: AccountFormat.usd(point.costUsd)))
            }
            if let cap = Self.shownCap(dailyCap, points: points) {
                RuleMark(y: .value("usd", cap))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                    .foregroundStyle(.secondary)
                    .annotation(position: .top, alignment: .trailing, spacing: 2) {
                        Text(verbatim: SettingsWords.text("usage.dailyLimit", AccountFormat.usd(cap)))
                            .font(MacTypography.caption)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 4)
                            // The bars go on behind the words.
                            .background(MacColors.page.opacity(0.85), in: .rect(cornerRadius: 3))
                    }
            }
            if let shown, points.indices.contains(shown) {
                // A mark of its own after all the others: a mark covers the annotations of those before it.
                PointMark(x: .value("day", points[shown].key), y: .value("usd", points[shown].costUsd))
                    .symbolSize(0)
                    .accessibilityHidden(true)
                    .annotation(
                        position: .top, spacing: 5,
                        overflowResolution: .init(x: .fit(to: .chart), y: .disabled)
                    ) { tip(points[shown]) }
            }
        }
        .chartYScale(domain: 0...Self.top(points: points, cap: Self.shownCap(dailyCap, points: points)))
        .chartXAxis {
            // A category axis marks every bar, whatever values it is given.
            let labelled = Set(Self.labelled(points.map(\.key), at: 8))
            AxisMarks { value in
                if let key = value.as(String.self), labelled.contains(key) {
                    AxisValueLabel(centered: false, collisionResolution: .disabled) {
                        Text(verbatim: UsageFormat.label(of: key)).fixedSize()
                    }
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                AxisGridLine().foregroundStyle(MacColors.separator)
                AxisValueLabel {
                    if let usd = value.as(Double.self) { Text(verbatim: AccountFormat.usd(usd)) }
                }
            }
        }
        .chartOverlay { proxy in
            GeometryReader { geometry in
                Color.clear
                    .contentShape(.rect)
                    .onContinuousHover { phase in
                        hovered = if case .active(let place) = phase { index(at: place, proxy, geometry) } else { nil }
                    }
                    .onTapGesture { if let index = index(at: $0, proxy, geometry) { pick(index) } }
            }
        }
        .frame(height: 190)
        .accessibilityIdentifier(MacSettingsIdentifiers.usageChart)
    }

    // MARK: - Private
    private var shown: Int? { hovered ?? picked }

    private func tip(_ point: UsagePointItem) -> some View {
        VStack(spacing: 0) {
            Text(verbatim: AccountFormat.usd(point.costUsd)).font(MacTypography.bodyStrong.monospacedDigit())
            Text(verbatim: UsageFormat.label(of: point.key)).font(MacTypography.caption).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .macCard(radius: MacMetrics.Radius.small)
    }

    private func index(at place: CGPoint, _ proxy: ChartProxy, _ geometry: GeometryProxy) -> Int? {
        guard let frame = proxy.plotFrame else { return nil }
        let plot = geometry[frame]
        guard plot.contains(place), let key = proxy.value(atX: place.x - plot.minX, as: String.self) else {
            return nil
        }
        return points.firstIndex { $0.key == key }
    }
}

// MARK: - Scale
extension UsageChart {

    /// The daily cap when the bars are days and one of them came to at least half of it; far above every bar it would
    /// only flatten them.
    static func shownCap(_ cap: Double?, points: [UsagePointItem]) -> Double? {
        guard let cap, cap > 0, let first = points.first, UsageFormat.isDay(first.key) else { return nil }
        return points.contains { $0.costUsd >= cap / 2 } ? cap : nil
    }

    /// The top of the scale, with room for the price over the highest bar.
    static func top(points: [UsagePointItem], cap: Double?) -> Double {
        let highest = max(points.map(\.costUsd).max() ?? 0, cap ?? 0)
        return highest > 0 ? highest * 1.3 : 1
    }

    /// A few bars keep to the width of a bar and do not fill the chart.
    static func width(of count: Int) -> MarkDimension { count > 6 ? .ratio(0.72) : .fixed(44) }

    /// At most `limit` of `keys`, evenly spread from the first one.
    static func labelled(_ keys: [String], at limit: Int) -> [String] {
        let step = max(1, Int((Double(keys.count) / Double(limit)).rounded(.up)))
        return stride(from: 0, to: keys.count, by: step).map { keys[$0] }
    }
}
