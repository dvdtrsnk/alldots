import CoreKit

// MARK: - Preview content
extension TasksState {

    /// A list for previews: one late task, three for today (one of them with notes, one done), one in a project.
    static var preview: TasksState {
        TasksState(
            phase: .content,
            newTaskDate: "2026-10-16",
            groups: [
                TaskGroup(kind: .late, rows: [
                    TaskRow(
                        id: "1",
                        title: "Daňové přiznání – podklady",
                        date: "2026-10-13",
                        projectId: "acc",
                        projectTitle: "Účetnictví",
                        projectColor: "#FF3B30",
                        overdue: true
                    )
                ]),
                TaskGroup(kind: .today, rows: [
                    TaskRow(
                        id: "2",
                        title: "Odeslat fakturu",
                        notes: "Tento úkol byl **přidán** přes CalDAV jako test.",
                        notesText: "Tento úkol byl přidán přes CalDAV jako test.",
                        flagged: true,
                        timeFrom: "14:00",
                        timeTo: "15:30"
                    ),
                    TaskRow(id: "3", title: "Zaplatit nájem", done: true, projectTitle: "Domácnost"),
                    TaskRow(
                        id: "4", title: "Paint the wall", projectId: "paint", projectTitle: "Painting",
                        projectColor: "#34C759", fromSubproject: true
                    )
                ])
            ],
            openCount: 2,
            projectOptions: [
                TaskFilterOption(id: "acc", title: "Účetnictví", color: "#FF3B30", count: 1),
                TaskFilterOption(id: "paint", title: "Painting", color: "#34C759", count: 1)
            ]
        )
    }
}
