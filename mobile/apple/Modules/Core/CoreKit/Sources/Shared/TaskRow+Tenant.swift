@preconcurrency internal import SharedSDK

extension TaskRow {

    /// Whether choosing the project `projectId` out of `options` moves the task to another tenant, by the shared rule.
    public func leavesTenant(choosing projectId: String?, of options: [TaskFilterOption]) -> Bool {
        let chosen = options.first { $0.id == projectId }
        return SharedSDK.TaskMovesKt.taskLeavesTenant(
            spaceId: spaceId,
            currentProjectId: self.projectId,
            projectId: projectId,
            chosen: chosen.map {
                SharedSDK.ProjectRef(
                    id: $0.id,
                    title: $0.title,
                    color: $0.color,
                    parentId: nil,
                    ancestors: $0.ancestors,
                    spaceId: $0.spaceId,
                    isShared: $0.isShared,
                    readOnly: false, eventColor: nil
                )
            }
        )
    }
}
