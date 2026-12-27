import CoreKit
import SwiftUI

struct SharingBlockedEvents: View {
    let events: [BlockingEvent]

    var body: some View {
        ForEach(events, id: \.id) { event in
            Text(verbatim: event.name ?? String(localized: "sharing.event.untitled", bundle: .module))
        }
    }
}
