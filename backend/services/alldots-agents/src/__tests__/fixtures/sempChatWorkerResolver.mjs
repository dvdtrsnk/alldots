import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const backend = resolvePath(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const transferFixtures = join(backend, "packages/data/dist/testSupport/projectTransferFixtures.js");

export function resolve(specifier, context, nextResolve) {
  if (specifier === "@alldots/data/testSupport/projectTransferFixtures") {
    return { url: pathToFileURL(transferFixtures).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
