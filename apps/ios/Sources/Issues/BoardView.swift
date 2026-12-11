import OSLog
import SchotyAPI
import SwiftUI

/// One requested card move. Anchors name the neighbours in the target column.
struct CardMove: Identifiable {
    let id = UUID()
    let issue: Issue
    let column: String
    var previous: String?
    var next: String?
    var transition: String?
    var acknowledgeBlocked = false
    var choices: [AvailableTransition] = []
    var warning = false
}

/// Neighbour anchors for placing `issue` at `index` among the other cards of a column.
func anchors(placing issue: Issue, at index: Int?, in cards: [Issue]) -> (previous: String?, next: String?) {
    let others = cards.filter { $0.id != issue.id }
    guard let index, index < others.count else { return (others.last?.id, nil) }
    return (index > 0 ? others[index - 1].id : nil, others[index].id)
}

struct BoardView: View {
    static let log = Logger(subsystem: "dev.schoty", category: "boards")
    let store: ShellStore
    let view: SavedView
    @Binding var selection: String?
    /// The Epic filter of a project's default board (ADR 0083): only this epic's issues, in the view's order.
    var epic: String?
    @State private var board: BoardColumns?
    @State private var cards: [String: [Issue]] = [:]
    @State private var unmapped: [Issue] = []
    @State private var error: String?
    /// A refused move; kept across the reload that follows it.
    @State private var moveError: String?
    @State private var busy = false
    @State private var pending: CardMove?
    @State private var choosing: Issue?
    @State private var background: UIImage?
    /// The board's longer side in points, for the size the image is decoded at.
    @State private var side: CGFloat = 0
    @Environment(\.displayScale) private var displayScale
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Group {
            if let board {
                if board.columns.isEmpty {
                    ContentUnavailableView("No columns", systemImage: "rectangle.split.3x1",
                                           description: Text("Add columns to this board on the web."))
                } else { columns(board) }
            } else if let error {
                ContentUnavailableView {
                    Label("Board unavailable", systemImage: "exclamationmark.triangle")
                } description: { Text(error) } actions: {
                    Button("Try again") { Task { await load() } }.accessibilityIdentifier("retryBoard")
                }
            } else { ProgressView("Loading board…") }
        }
        // A project's default board is named after the project; its tab says Board.
        .navigationTitle(view.projectDefault ? view.scopeId.flatMap { store.project($0)?.name } ?? view.name : view.name)
        .navigationBarTitleDisplayMode(.inline) // Columns need the height more than a large title.
        .safeAreaInset(edge: .bottom) {
            if let error = moveError ?? (board == nil ? nil : error) {
                Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.readableRed).padding().background(.bar)
                    .accessibilityIdentifier("boardError")
            }
        }
        .task(id: "\(store.revision)-\(epic ?? "")") { await load() }
        .onGeometryChange(for: CGFloat.self) { max($0.size.width, $0.size.height) } action: { side = $0 }
        .task(id: "\(view.display.backgroundImage ?? "")-\(Int(side * displayScale))") {
            let image = await store.backgroundImage(view, maxPixels: side * displayScale)
            if !Task.isCancelled { background = image }
        }
        .refreshable { await load() }
        .sheet(item: $choosing) { issue in
            if let board { MoveSheet(issue: issue, board: board, manual: manual(board), cards: cards, from: column(of: issue)) { move($0) } }
        }
        .confirmationDialog("Choose a transition", isPresented: Binding(
            get: { !(pending?.choices.isEmpty ?? true) }, set: { if !$0 { pending = nil } }
        ), titleVisibility: .visible, presenting: pending) { request in
            ForEach(request.choices, id: \.id) { choice in
                Button(choice.name) { var next = request; next.choices = []; next.transition = choice.id; move(next) }
            }
        } message: { request in Text("More than one transition leads to this column for \(request.issue.key).") }
        .confirmationDialog("Open blockers", isPresented: Binding(
            get: { pending?.warning ?? false }, set: { if !$0 { pending = nil } }
        ), titleVisibility: .visible, presenting: pending) { request in
            Button("Move anyway") { var next = request; next.warning = false; next.acknowledgeBlocked = true; move(next) }
        } message: { request in Text("\(request.issue.key) has open blockers. Move it anyway?") }
    }

    private func columns(_ board: BoardColumns) -> some View {
        // One scroll view in both directions. Nested per-column scroll views left stale
        // accessibility frames, which misplaced accessibility focus and test taps.
        ScrollView([.horizontal, .vertical]) {
            HStack(alignment: .top, spacing: 8) {
                ForEach(board.columns, id: \.id) { column in
                    columnView(id: column.id, name: column.name, status: status(of: column), items: cards[column.id] ?? [], board: board)
                }
                if !unmapped.isEmpty { columnView(id: nil, name: "Unmapped", status: nil, items: unmapped, board: board) }
            }
            .padding()
        }
        // Decorative (ADR 0061); text drawn on it sits on the scrim.
        .background {
            if let background {
                Image(uiImage: background).resizable().scaledToFill().accessibilityHidden(true)
            }
        }
        .clipped()
        .disabled(busy)
    }

    /// Cards keep their board order only when nothing is filtered out, so reordering is off meanwhile (as on the web).
    private func manual(_ board: BoardColumns) -> Bool { board.manualRank && epic == nil }

    /// The status a column's header shows: the one category and colour all its mapped statuses share, if they do.
    private func status(of column: Components.Schemas.BoardColumn) -> Components.Schemas.WorkflowStatus? {
        let statuses = column.mappings.map { store.cachedTypes($0.projectId).status(type: $0._type, id: $0.status) }
        guard let first = statuses.first ?? nil,
              statuses.allSatisfy({ $0?.category == first.category && $0?.color == first.color }) else { return nil }
        return first
    }

    private func columnView(id: String?, name: String, status: Components.Schemas.WorkflowStatus?, items: [Issue], board: BoardColumns) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            // Small-capital column header with its count (ADR 0072), as a status lozenge when the column has one status (ADR 0073).
            HStack(spacing: 6) {
                if let status {
                    StatusLozenge(name: name, status: status)
                } else {
                    Text(name.uppercased()).font(.caption.weight(.semibold)).tracking(0.5)
                        .foregroundStyle(background == nil ? .readableSecondary : .boardScrimText)
                        .accessibilityLabel(name)
                }
                // Semibold: a lone thin "0" measured below 4.5:1 in the contrast audit.
                Text("\(items.count)").font(.caption.weight(.semibold)).foregroundStyle(background == nil ? .readableSecondary : .boardScrimText)
            }
            .boardScrim(background != nil)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            if id == nil {
                Text("These issues match the board but their status has no column.").font(.caption)
                    .foregroundStyle(background == nil ? .readableSecondary : .boardScrimText)
                    .boardScrim(background != nil)
            }
            LazyVStack(spacing: 4) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, issue in
                    card(issue, column: id, index: index, board: board)
                }
            }
            // A lazy stack kept the card heights it measured before a text size change, so wrapped
            // titles were clipped until the cards were rebuilt; rebuild them when the size changes.
            .id(dynamicTypeSize)
        }
        .frame(width: 280, alignment: .top)
        .padding(8)
        .background(background == nil ? AnyShapeStyle(.boardColumn) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 6))
        .dropDestination(for: String.self) { ids, _ in
            drop(ids, on: id, before: nil, board: board)
        }
        .accessibilityIdentifier("column-\(name)")
    }

    private func card(_ issue: Issue, column: String?, index: Int, board: BoardColumns) -> some View {
        let types = store.cachedTypes(issue.projectId)
        // Unmapped cards have no column to move from, as on the web.
        let others = column == nil ? [] : board.columns.filter { $0.id != column }
        let siblings = column.flatMap { cards[$0] } ?? []
        let manual = manual(board)
        // The move button sits beside the open button, never on top of it, so a tap
        // reaches exactly one control and moving needs no drag or long press.
        return HStack(alignment: .top, spacing: 0) {
            Button { selection = issue.key } label: {
                IssueRow(issue: issue, types: types)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            // Drag and the long-press menu stay on the card body so they never take the move menu's tap.
            .draggable(issue.id)
            .contextMenu {
                ForEach(others, id: \.id) { target in
                    Button("Move to \(target.name)") { move(.init(issue: issue, column: target.id, previous: manual ? cards[target.id]?.last?.id : nil)) }
                }
                if column != nil { Button("Move…") { choosing = issue } }
            }
            .accessibilityIdentifier("card-\(issue.key)")
            .accessibilityHint("Actions move this card between columns.")
            .accessibilityActions {
                ForEach(others, id: \.id) { target in
                    Button("Move to \(target.name)") { move(.init(issue: issue, column: target.id, previous: manual ? cards[target.id]?.last?.id : nil)) }
                }
                if manual, let column, index > 0 {
                    Button("Move up") { let a = anchors(placing: issue, at: index - 1, in: siblings); move(.init(issue: issue, column: column, previous: a.previous, next: a.next)) }
                }
                if manual, let column, index < siblings.count - 1 {
                    Button("Move down") { let a = anchors(placing: issue, at: index + 1, in: siblings); move(.init(issue: issue, column: column, previous: a.previous, next: a.next)) }
                }
                if column != nil { Button("Move…") { choosing = issue } }
            }
            if column != nil {
                // Same as the web: a visible Move… control opening the column and position choice.
                Button { choosing = issue } label: {
                    Image(systemName: "arrow.left.arrow.right.circle").padding(10).contentShape(.rect)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Move \(issue.key)")
                .accessibilityIdentifier("move-\(issue.key)")
            }
        }
        // The raised-card shadow sits on the card shape only, not on its text.
        .background {
            RoundedRectangle(cornerRadius: 4).fill(.card)
                .shadow(color: .raised.opacity(0.25), radius: 0.5, y: 1)
                .shadow(color: .raised.opacity(0.3), radius: 0.5)
        }
        .dropDestination(for: String.self) { ids, _ in drop(ids, on: column, before: issue.id, board: board) }
    }

    private func column(of issue: Issue) -> String? { cards.first { $0.value.contains { $0.id == issue.id } }?.key }

    /// Drops a card into a column, before the card `before` when it was dropped on one.
    private func drop(_ ids: [String], on column: String?, before: String?, board: BoardColumns) {
        guard let column, let id = ids.first, id != before,
              let issue = (cards.values.flatMap { $0 } + unmapped).first(where: { $0.id == id }) else { return }
        let target = cards[column] ?? []
        let index = before.flatMap { b in target.filter { $0.id != issue.id }.firstIndex { $0.id == b } }
        if column == self.column(of: issue) && !manual(board) { return }
        let place: (previous: String?, next: String?) = manual(board) ? anchors(placing: issue, at: index, in: target) : (nil, nil)
        move(.init(issue: issue, column: column, previous: place.previous, next: place.next))
    }

    private func load() async {
        do {
            let loaded = try await store.api.columns(view.id)
            var loadedCards: [String: [Issue]] = [:]
            var loose: [Issue] = []
            if let epic {
                // One query with the view's filter and the epic, placed in columns by the board's mappings.
                guard let query = view.query else {
                    error = "This board refers to things you can’t see, so it can’t be filtered."
                    return
                }
                let epicFilter = Components.Schemas.IssueFilter(kind: .epic, id: epic)
                let filter = query.filter.map { Components.Schemas.IssueFilter(kind: .and, children: [$0, epicFilter]) } ?? epicFilter
                (loadedCards, loose) = boardBuckets(try await store.api.allIssues(.init(filter: filter, sort: query.sort)), columns: loaded.columns)
            } else {
                try await withThrowingTaskGroup(of: (String, [Issue]).self) { group in
                    for column in loaded.columns { group.addTask { [api = store.api] in (column.id, try await api.cards(view.id, column: column.id)) } }
                    for try await (id, items) in group { loadedCards[id] = items }
                }
                loose = loaded.unmappedCount > 0 ? try await store.api.cards(view.id, column: nil) : []
            }
            for project in Set((loadedCards.values.flatMap { $0 } + loose).map(\.projectId)) { _ = try? await store.types(project) }
            (board, cards, unmapped, error) = (loaded, loadedCards, loose, nil)
        } catch {
            if !Task.isCancelled { self.error = describe(error) }
        }
    }

    private func move(_ request: CardMove) {
        guard !busy else { return }
        let from = column(of: request.issue)
        let name = board?.columns.first { $0.id == request.column }?.name ?? "column"
        busy = true
        Task {
            defer { busy = false; store.changed() }
            do {
                if from == request.column {
                    try await store.api.reorder(view: view.id, request.issue, after: request.previous, before: request.next)
                } else {
                    try await store.api.move(view: view.id, request.issue, to: request.column, after: request.previous, before: request.next,
                                             transition: request.transition, acknowledgeBlocked: request.acknowledgeBlocked)
                }
                pending = nil
                moveError = nil
                AccessibilityNotification.Announcement("Moved \(request.issue.key) to \(name).").post()
            } catch let problem as APIProblem where problem.code == "transition_choice_required" {
                var next = request
                next.choices = problem.transitions
                pending = next
            } catch let problem as APIProblem where problem.code == "transition_warning" {
                var next = request
                next.warning = true
                pending = next
            } catch let problem as APIProblem where ["stale_board", "stale_version", "invalid_page"].contains(problem.code ?? "") {
                pending = nil
                moveError = "The board changed while you were moving the card. It has been refreshed; try again."
            } catch {
                pending = nil
                moveError = describe(error)
            }
        }
    }
}

extension ShapeStyle where Self == Color {
    /// ADR 0061: text on a board image uses the default text colors on an 85 % surface scrim,
    /// at least 4.5:1 over any image.
    static var boardScrimText: Color { Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: 0xF0F3F6) : UIColor(hex: 0x1F2328) }) }
    static var boardScrim: Color {
        Color(UIColor { ($0.userInterfaceStyle == .dark ? UIColor(hex: 0x0D1117) : .white).withAlphaComponent(0.85) })
    }
}

/// Issues placed in columns by the board's (project, type, status) mappings, as the server places cards;
/// those no column maps are returned apart.
func boardBuckets(_ issues: [Issue], columns: [Components.Schemas.BoardColumn]) -> (cards: [String: [Issue]], unmapped: [Issue]) {
    var columnOf: [String: String] = [:]
    for column in columns {
        for m in column.mappings where columnOf["\(m.projectId):\(m._type):\(m.status)"] == nil { columnOf["\(m.projectId):\(m._type):\(m.status)"] = column.id }
    }
    var cards: [String: [Issue]] = [:]
    var unmapped: [Issue] = []
    for issue in issues {
        if let id = columnOf["\(issue.projectId):\(issue._type):\(issue.status)"] { cards[id, default: []].append(issue) } else { unmapped.append(issue) }
    }
    return (cards, unmapped)
}

private extension UIColor {
    convenience init(hex: Int) {
        self.init(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

private extension View {
    @ViewBuilder func boardScrim(_ on: Bool) -> some View {
        if on { foregroundStyle(.boardScrimText).padding(.horizontal, 6).padding(.vertical, 2).background(.boardScrim, in: .rect(cornerRadius: 6)) }
        else { self }
    }
}

/// Alternative to dragging: choose a column and a position.
private struct MoveSheet: View {
    let issue: Issue
    let board: BoardColumns
    let manual: Bool
    let cards: [String: [Issue]]
    let from: String?
    let onMove: (CardMove) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var column = ""
    @State private var position = -1

    var body: some View {
        let others = (cards[column] ?? []).filter { $0.id != issue.id }
        NavigationStack {
            Form {
                Picker("Column", selection: $column) {
                    ForEach(board.columns, id: \.id) { Text($0.name).tag($0.id) }
                }
                .onChange(of: column) { position = -1 }
                .accessibilityIdentifier("moveColumn")
                if manual {
                    Picker("Position", selection: $position) {
                        ForEach(Array(others.enumerated()), id: \.element.id) { index, item in Text("Before \(item.key)").tag(index) }
                        Text("At the end").tag(-1)
                    }
                }
            }
            .navigationTitle("Move \(issue.key)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Move card") {
                        let place = manual ? anchors(placing: issue, at: position < 0 ? nil : position, in: cards[column] ?? []) : (previous: nil, next: nil)
                        dismiss()
                        onMove(.init(issue: issue, column: column, previous: place.previous, next: place.next))
                    }
                    .disabled(column.isEmpty)
                    .accessibilityIdentifier("moveCard")
                }
            }
            .onAppear { column = from ?? board.columns.first?.id ?? "" }
        }
    }
}
