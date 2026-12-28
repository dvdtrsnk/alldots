import CoreKit
import DesignSystem
import SwiftUI

extension HabitMark {

    /// The fill of a square of the heatmap and of the legend.
    var fill: Color {
        switch self {
        case .done: Color.green
        case .skipped: Color.gray.opacity(0.4)
        case .missed: Color.red.opacity(0.35)
        case .pending: Color.clear
        }
    }

    /// An open day has no fill, only an outline in the accent color.
    var outline: Color? {
        self == .pending ? Theme.Colors.appAccent : nil
    }

    var localizedName: LocalizedStringKey {
        switch self {
        case .done: "habits.mark.done"
        case .skipped: "habits.mark.skipped"
        case .missed: "habits.mark.missed"
        case .pending: "habits.mark.pending"
        }
    }
}
