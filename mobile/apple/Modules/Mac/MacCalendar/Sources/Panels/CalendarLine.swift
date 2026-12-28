import MacKit
import SwiftUI

/// The hairline between the parts of a column or a form. A `Divider` turns into a strong line on glass.
struct CalendarLine: View {

    // MARK: - Body
    var body: some View {
        MacColors.separator.frame(height: 1)
    }
}
