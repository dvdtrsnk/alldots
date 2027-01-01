/** The edges `createRelationWithClient` returned that it did not insert. */
const repeatedEdges = new WeakSet<object>();
/** Those of them whose metadata it replaced by different metadata. */
const replacedMetadataEdges = new WeakSet<object>();

export function markRepeatedRelationPut(edge: object, replacedMetadata: boolean): void {
  repeatedEdges.add(edge);
  if (replacedMetadata) replacedMetadataEdges.add(edge);
}

/** Whether `answer` is an edge a put returned that was stored already. */
export function isRepeatedRelationPut(answer: unknown): boolean {
  return typeof answer === "object" && answer !== null && repeatedEdges.has(answer);
}

/** Whether `answer` is such an edge whose put changed its metadata. */
export function readReplacedRelationMetadata(answer: unknown): boolean {
  return typeof answer === "object" && answer !== null && replacedMetadataEdges.has(answer);
}
