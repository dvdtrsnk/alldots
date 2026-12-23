import MacKit
import SwiftUI

/// "Open", "Open in a new tab" and "Open in a new window" of a context menu.
struct SempOpenMenu: View {

    // MARK: - Dependencies
    let destination: MacDestination
    let navigator: MacNavigator

    // MARK: - Body
    var body: some View {
        Button { navigator.open(destination, destination.naturalDisposition) } label: {
            Text("semp.menu.open", bundle: .module)
        }
        Button { navigator.open(destination, .newTab) } label: { Text("semp.menu.newTab", bundle: .module) }
        Button { navigator.open(destination, .newWindow) } label: { Text("semp.menu.newWindow", bundle: .module) }
    }
}
