/** The edges `createRelationWithClient` returned that it did not insert. */
const repeatedEdges = new WeakSet<object>();

export function markRepeatedRelationPut(edge: object): void {
  repeatedEdges.add(edge);
}

/** Whether `answer` is an edge a put returned that was stored already. */
export function isRepeatedRelationPut(answer: unknown): boolean {
  return typeof answer === "object" && answer !== null && repeatedEdges.has(answer);
}
