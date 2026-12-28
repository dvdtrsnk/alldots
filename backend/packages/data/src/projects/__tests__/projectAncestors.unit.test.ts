import { describe, expect, it } from "vitest";
import { deepestOnOneChain, topmostAncestorOfAll } from "../projectAncestors.js";

/** Live ancestors by project, nearest first, as `listLiveProjectAncestors` answers them. */
function ancestors(entries: Record<string, string[]>): Map<string, { id: string }[]> {
  return new Map(Object.entries(entries).map(([id, above]) => [id, above.map((ancestor) => ({ id: ancestor }))]));
}

// P is the root, C a child of P, G a child of C; S1 and S2 are two other children of P; X and Y are unrelated roots.
const TREE = ancestors({ P: [], C: ["P"], G: ["C", "P"], S1: ["P"], S2: ["P"], X: [], Y: [] });

describe("deepestOnOneChain", () => {
  it("gives the project that is the only one", () => {
    expect(deepestOnOneChain(["C"], TREE)).toBe("C");
  });

  it("gives nothing for no project", () => {
    expect(deepestOnOneChain([], TREE)).toBeNull();
  });

  it("gives the deepest of a parent and its child, in either order", () => {
    expect(deepestOnOneChain(["P", "C"], TREE)).toBe("C");
    expect(deepestOnOneChain(["C", "P"], TREE)).toBe("C");
  });

  it("gives the deepest of three levels, in any order", () => {
    expect(deepestOnOneChain(["C", "G", "P"], TREE)).toBe("G");
    expect(deepestOnOneChain(["G", "P", "C"], TREE)).toBe("G");
  });

  it("gives the deepest when a level of the chain is not among the projects", () => {
    expect(deepestOnOneChain(["P", "G"], TREE)).toBe("G");
  });

  it("gives nothing for two siblings", () => {
    expect(deepestOnOneChain(["S1", "S2"], TREE)).toBeNull();
  });

  it("gives nothing for a parent with two children, which is a tree and not a chain", () => {
    expect(deepestOnOneChain(["P", "S1", "S2"], TREE)).toBeNull();
  });

  it("gives nothing for a chain and a project outside it", () => {
    expect(deepestOnOneChain(["P", "C", "X"], TREE)).toBeNull();
  });

  it("gives nothing for unrelated roots and for a project whose ancestors are not in the set", () => {
    expect(deepestOnOneChain(["X", "Y"], TREE)).toBeNull();
    expect(deepestOnOneChain(["G", "S1"], TREE)).toBeNull();
  });

  it("reads a project without an entry as one with no ancestors", () => {
    expect(deepestOnOneChain(["P", "UNKNOWN"], TREE)).toBeNull();
    expect(deepestOnOneChain(["UNKNOWN"], TREE)).toBe("UNKNOWN");
  });
});

describe("topmostAncestorOfAll", () => {
  it("gives the project that is the only one", () => {
    expect(topmostAncestorOfAll(["C"], TREE)).toBe("C");
  });

  it("gives nothing for no project", () => {
    expect(topmostAncestorOfAll([], TREE)).toBeNull();
  });

  it("gives the parent of a parent and its child, in either order", () => {
    expect(topmostAncestorOfAll(["P", "C"], TREE)).toBe("P");
    expect(topmostAncestorOfAll(["C", "P"], TREE)).toBe("P");
  });

  it("gives the root of three levels, in any order", () => {
    expect(topmostAncestorOfAll(["G", "C", "P"], TREE)).toBe("P");
    expect(topmostAncestorOfAll(["C", "P", "G"], TREE)).toBe("P");
  });

  it("gives the parent of two children that are siblings", () => {
    expect(topmostAncestorOfAll(["S1", "P", "S2"], TREE)).toBe("P");
  });

  it("gives the parent of a child and a grandchild that lie on different branches", () => {
    expect(topmostAncestorOfAll(["P", "S1", "G"], TREE)).toBe("P");
  });

  it("gives nothing for two siblings, as neither is an ancestor of the other", () => {
    expect(topmostAncestorOfAll(["S1", "S2"], TREE)).toBeNull();
  });

  it("gives nothing for a parent and its child with a project outside their subtree", () => {
    expect(topmostAncestorOfAll(["P", "C", "X"], TREE)).toBeNull();
  });

  it("gives nothing for unrelated roots", () => {
    expect(topmostAncestorOfAll(["X", "Y"], TREE)).toBeNull();
  });

  it("gives nothing when the project above the others is only an ancestor of some of them", () => {
    expect(topmostAncestorOfAll(["C", "G", "S1"], TREE)).toBeNull();
  });

  it("gives nothing when two projects would each be the ancestor of the other, as stored edges never leave", () => {
    const cycle = ancestors({ A: ["B"], B: ["A"] });
    expect(topmostAncestorOfAll(["A", "B"], cycle)).toBeNull();
  });
});
