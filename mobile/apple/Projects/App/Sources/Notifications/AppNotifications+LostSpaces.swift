import Foundation

// MARK: - Lost spaces
extension AppNotifications {

    /// Removes from Notification Center the shown notifications of the space `spaceId`, which the person lost, and no
    /// other.
    func removeDelivered(ofSpace spaceId: String) async {
        let lost = await center.delivered()
            .filter { service.belongs($0.userInfo, toSpace: spaceId) }
            .map(\.identifier)
        if !lost.isEmpty { center.removeDelivered(lost) }
    }
}
