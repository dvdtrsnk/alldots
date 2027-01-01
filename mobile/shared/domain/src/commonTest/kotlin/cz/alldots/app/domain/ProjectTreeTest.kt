package cz.alldots.app.domain

import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.ProjectTreeRefusal
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ProjectTreeTest {
    /** a, b, c at the top; a has a1 and a2; a1 has a1x; b has b1. In this incoming order. */
    private val forest = ProjectTree.of(
        listOf(
            node("a"), node("b"), node("a2", "a"), node("c"), node("a1", "a"), node("a1x", "a1"), node("b1", "b"),
        ),
    )

    @Test fun `roots and children keep the incoming order`() {
        assertEquals(listOf("a", "b", "c"), forest.roots)
        assertEquals(listOf("a2", "a1"), forest.childrenOf("a"))
        assertEquals(listOf("a1x"), forest.childrenOf("a1"))
        assertEquals(emptyList(), forest.childrenOf("c"))
        assertEquals(emptyList(), forest.childrenOf("unknown"))
        assertEquals(7, forest.ids.size)
    }

    @Test fun `ids list every project with its parent right before its children`() {
        assertEquals(listOf("a", "a2", "a1", "a1x", "b", "b1", "c"), forest.ids)
    }

    @Test fun `descendants are depth first with parents before children and exclude the project itself`() {
        assertEquals(listOf("a2", "a1", "a1x"), forest.descendantsOf("a"))
        assertEquals(listOf("a1x"), forest.descendantsOf("a1"))
        assertEquals(emptyList(), forest.descendantsOf("c"))
        assertEquals(emptyList(), forest.descendantsOf("unknown"))
    }

    @Test fun `the subtree is the project and everything below it and an unknown project is only itself`() {
        assertEquals(setOf("a", "a2", "a1", "a1x"), forest.subtreeOf("a"))
        assertEquals(setOf("c"), forest.subtreeOf("c"))
        assertEquals(setOf("elsewhere"), forest.subtreeOf("elsewhere"))
    }

    @Test fun `ancestors run from the top level down to the parent`() {
        assertEquals(listOf("a", "a1"), forest.ancestorsOf("a1x"))
        assertEquals(emptyList(), forest.ancestorsOf("a"))
        assertEquals(emptyList(), forest.ancestorsOf("unknown"))
        assertEquals("a1", forest.parentOf("a1x"))
        assertNull(forest.parentOf("a"))
        assertNull(forest.parentOf("unknown"))
    }

    @Test fun `a level counts from 1 at the top and is 0 for an unknown project`() {
        assertEquals(1, forest.levelOf("a"))
        assertEquals(3, forest.levelOf("a1x"))
        assertEquals(0, forest.levelOf("unknown"))
    }

    @Test fun `the path is the names from the top down to the project and empty when unknown`() {
        assertEquals(listOf("Name a", "Name a1", "Name a1x"), forest.pathOf("a1x"))
        assertEquals(listOf("Name c"), forest.pathOf("c"))
        assertEquals(emptyList(), forest.pathOf("unknown"))
    }

    @Test fun `a project reference knows its parent and the names above it`() {
        assertEquals(ProjectRef("a1x", "Name a1x", null, "a1", listOf("Name a", "Name a1")), forest.refOf("a1x"))
        assertEquals(ProjectRef("c", "Name c"), forest.refOf("c"))
        assertNull(forest.refOf("unknown"))
    }

    @Test fun `a project whose parent is not in the list reads as a top-level project`() {
        val tree = ProjectTree.of(listOf(node("child", "trashed-parent"), node("grandchild", "child")))
        assertEquals(listOf("child"), tree.roots)
        assertNull(tree.parentOf("child"))
        assertEquals(listOf("grandchild"), tree.descendantsOf("child"))
        assertEquals(1, tree.levelOf("child"))
    }

    @Test fun `a project that names itself as its parent is a top-level project`() {
        val tree = ProjectTree.of(listOf(node("loop", "loop")))
        assertEquals(listOf("loop"), tree.roots)
        assertEquals(emptyList(), tree.descendantsOf("loop"))
    }

    @Test fun `two projects that name each other cut the one that comes last loose whatever the walk`() {
        val tree = ProjectTree.of(listOf(node("x", "y"), node("y", "x")))
        assertEquals(listOf("y"), tree.roots)
        assertEquals(listOf("x"), tree.descendantsOf("y"))
        assertEquals(emptyList(), tree.descendantsOf("x"))
        assertEquals("y", tree.parentOf("x"))
    }

    @Test fun `a longer cycle is broken once and every project stays in the tree`() {
        val tree = ProjectTree.of(listOf(node("p", "r"), node("q", "p"), node("r", "q"), node("t", "q")))
        assertEquals(listOf("r"), tree.roots)
        assertEquals(listOf("q", "p", "t").sorted(), tree.descendantsOf("r").sorted())
        assertEquals(4, tree.ids.size)
    }

    @Test fun `a project listed twice counts once as its first entry says`() {
        val tree = ProjectTree.of(listOf(node("a"), node("b", "a"), node("b", null)))
        assertEquals(listOf("a"), tree.roots)
        assertEquals(listOf("b"), tree.childrenOf("a"))
        assertEquals(2, tree.ids.size)
    }

    @Test fun `an empty list is an empty tree`() {
        val tree = ProjectTree.of(emptyList())
        assertEquals(emptyList(), tree.roots)
        assertEquals(emptyList(), tree.ids)
        assertFalse("a" in tree)
    }

    @Test fun `a chain far deeper than the limit builds and walks without recursion`() {
        val depth = 5_000
        val chain = (0 until depth).map { node("n$it", if (it == 0) null else "n${it - 1}") }
        val tree = ProjectTree.of(chain)
        assertEquals(depth, tree.levelOf("n${depth - 1}"))
        assertEquals(depth - 1, tree.descendantsOf("n0").size)
        assertEquals(depth, tree.ids.size)
    }

    @Test fun `contains and node tell whether the tree knows a project`() {
        assertTrue("a1" in forest)
        assertFalse("zzz" in forest)
        assertEquals("Name a1", forest.node("a1")?.title)
        assertNull(forest.node("zzz"))
    }

    /** A chain l1 > l2 > ... of [length] levels, a project `solo` of no children and `pair` with one child. */
    private fun chain(length: Int) = ProjectTree.of(
        (1..length).map { node("l$it", if (it == 1) null else "l${it - 1}") } +
            listOf(node("solo"), node("pair"), node("pair-child", "pair")),
    )

    @Test fun `a project cannot go under itself`() {
        assertEquals(ProjectTreeRefusal.OWN_PARENT, forest.refusalOfMove("a", "a"))
    }

    @Test fun `a system project cannot be nested and nothing can be nested under one`() {
        val tree = ProjectTree.of(
            listOf(node("system", system = true), node("plain"), node("other-system", system = true)),
        )
        assertEquals(ProjectTreeRefusal.SYSTEM_NOT_NESTABLE, tree.refusalOfMove("system", "plain"))
        assertEquals(ProjectTreeRefusal.SYSTEM_NOT_NESTABLE, tree.refusalOfMove("plain", "system"))
        assertEquals(ProjectTreeRefusal.SYSTEM_NOT_NESTABLE, tree.refusalOfMove("system", "other-system"))
        assertNull(tree.refusalOfMove("system", null))
    }

    @Test fun `a project cannot go under one of its own subprojects at any depth`() {
        assertEquals(ProjectTreeRefusal.CYCLE, forest.refusalOfMove("a", "a1"))
        assertEquals(ProjectTreeRefusal.CYCLE, forest.refusalOfMove("a", "a1x"))
        assertNull(forest.refusalOfMove("a1", "b"))
        assertNull(forest.refusalOfMove("a1x", "a"))
    }

    @Test fun `the checks run in the server's order with itself first then system then the cycle`() {
        val tree = ProjectTree.of(listOf(node("s", system = true), node("s-child", "s")))
        assertEquals(ProjectTreeRefusal.OWN_PARENT, tree.refusalOfMove("s", "s"))
        assertEquals(ProjectTreeRefusal.SYSTEM_NOT_NESTABLE, tree.refusalOfMove("s", "s-child"))
    }

    @Test fun `a project may be put at the tenth level`() {
        assertNull(chain(9).refusalOfMove("solo", "l9"))
    }

    @Test fun `a project cannot be put at the eleventh level`() {
        assertEquals(ProjectTreeRefusal.DEPTH_EXCEEDED, chain(10).refusalOfMove("solo", "l10"))
    }

    @Test fun `moving a subtree counts its own height against the limit`() {
        val tree = chain(9)
        assertEquals(ProjectTreeRefusal.DEPTH_EXCEEDED, tree.refusalOfMove("pair", "l9"))
        assertNull(tree.refusalOfMove("pair", "l8"))
        assertEquals(10, PROJECT_TREE_MAX_DEPTH)
    }

    @Test fun `clearing the parent is always allowed and so is a move under the parent it already has`() {
        assertNull(forest.refusalOfMove("a1x", null))
        assertNull(forest.refusalOfMove("a", null))
        assertNull(forest.refusalOfMove("a1", "a"))
    }

    @Test fun `a project or parent the tree does not know is refused only for what is known of it`() {
        assertNull(forest.refusalOfMove("unknown", "a"))
        assertNull(forest.refusalOfMove("a", "unknown"))
        assertEquals(ProjectTreeRefusal.OWN_PARENT, forest.refusalOfMove("unknown", "unknown"))
    }

    @Test fun `the targets of a move are every project no refusal stands against in tree order`() {
        assertEquals(listOf("a", "a2", "b", "b1", "c"), forest.moveTargetsOf("a1"))
        assertEquals(listOf("a", "a2", "a1", "a1x", "b", "b1"), forest.moveTargetsOf("c"))
    }

    @Test fun `a target so deep that the move would pass the depth limit is no target`() {
        val tree = chain(10)
        assertFalse("l10" in tree.moveTargetsOf("solo"))
        assertTrue("l9" in tree.moveTargetsOf("solo"))
        assertFalse("l9" in tree.moveTargetsOf("pair"))
        assertTrue("l8" in tree.moveTargetsOf("pair"))
    }

    @Test fun `a system project has no target and is no target`() {
        val tree = ProjectTree.of(listOf(node("system", system = true), node("plain"), node("other")))
        assertEquals(emptyList(), tree.moveTargetsOf("system"))
        assertEquals(listOf("other"), tree.moveTargetsOf("plain"))
    }
}

class ProjectTreeTenantTest {
    @Test fun `a reference says where the project lives, whether it is the shared root and whether it is read-only`() {
        val tree = ProjectTree.of(
            listOf(
                ProjectNode("root", "Root", null, tenant = Tenant.Space("s"), shared = true, readOnly = true),
                ProjectNode("sub", "Sub", "root", tenant = Tenant.Space("s"), readOnly = true),
                ProjectNode("own", "Own", null),
            ),
        )

        assertEquals(
            ProjectRef(
                "root",
                "Root",
                spaceId = "s",
                isShared = true,
                readOnly = true,
                eventColor = SHARED_EVENT_COLOR,
            ),
            tree.refOf("root"),
        )
        assertEquals(
            ProjectRef(
                "sub",
                "Sub",
                parentId = "root",
                ancestors = listOf("Root"),
                spaceId = "s",
                readOnly = true,
                eventColor = SHARED_EVENT_COLOR,
            ),
            tree.refOf("sub"),
        )
        assertEquals(ProjectRef("own", "Own"), tree.refOf("own"))
        assertEquals(Tenant.Space("s"), tree.refOf("sub")?.tenant)
        assertEquals(Tenant.Personal, tree.refOf("own")?.tenant)
    }

    @Test fun `the event color of a shared project is that of its area, else its own, else the shared one`() {
        val cases = listOf(
            Triple("#111111", "#222222", "#111111"),
            Triple("#111111", null, "#111111"),
            Triple(null, "#222222", "#222222"),
            Triple(null, null, SHARED_EVENT_COLOR),
        )
        for ((area, own, drawn) in cases) {
            val tree = ProjectTree.of(
                listOf(ProjectNode("p", "P", null, color = own, tenant = Tenant.Space("s"), areaColor = area)),
            )
            assertEquals(drawn, tree.refOf("p")?.eventColor, "area $area, own $own")
        }
        val personal = ProjectTree.of(listOf(ProjectNode("p", "P", null, color = "#222222")))
        assertNull(personal.refOf("p")?.eventColor)
    }

    @Test fun `a tenant never read is one that did not answer unless told otherwise`() {
        val space = Tenant.Space("s1")

        assertEquals(setOf<Tenant>(space), ProjectTree.of(emptyList(), setOf(space)).unanswered)
        assertEquals(setOf<Tenant>(space), ProjectTree.of(emptyList(), emptySet(), setOf(space)).unanswered)
        assertEquals(emptySet(), ProjectTree.of(emptyList(), emptySet(), setOf(space)).unread)
    }
}
