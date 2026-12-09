import CoreKit
import SwiftUI

extension CalendarDayView {

    /// Opens the item a tap highlighted once its colour has shown, then lets the colour go once the sheet covers it.
    /// It runs as the day view's task for that item, so a day view that goes away first opens nothing.
    func openHighlighted() async {
        guard let id = highlightedItemId,
              (try? await Task.sleep(for: .milliseconds(CalendarDayHighlight.showMilliseconds))) != nil else { return }
        viewModel.gesture(.tap(itemId: id))
        guard (try? await Task.sleep(for: .milliseconds(CalendarDayHighlight.holdMilliseconds))) != nil else { return }
        highlightedItemId = nil
    }

    /// Opens the night a tap highlighted once its colour has shown, then lets the colour go once the sheet covers it.
    func openHighlightedNight() async {
        guard let night = highlightedNight,
              (try? await Task.sleep(for: .milliseconds(CalendarDayHighlight.showMilliseconds))) != nil else { return }
        viewModel.open(.sleep(night: night))
        guard (try? await Task.sleep(for: .milliseconds(CalendarDayHighlight.holdMilliseconds))) != nil else { return }
        highlightedNight = nil
    }
}

/// How long a tapped item, in the day or the month, shows its full colour before its details come and until they
/// cover it.
enum CalendarDayHighlight {

    static let showMilliseconds = 120
    static let holdMilliseconds = 500
}
