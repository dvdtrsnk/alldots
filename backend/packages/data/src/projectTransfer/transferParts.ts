// The parts a project is made of. Each is a file under `parts/`; what the move does with its tables stands there.
import { agentPart } from "./parts/agent.js";
import { eventsPart } from "./parts/events.js";
import { filesPart } from "./parts/files.js";
import { habitsPart } from "./parts/habits.js";
import { itemsPart } from "./parts/items.js";
import { pagesPart } from "./parts/pages.js";
import type { TransferPart } from "./parts/part.js";
import { recordingsPart } from "./parts/recordings.js";

/** In the order the target gets their rows; they leave the source in the reverse one, so the items go last. */
export const TRANSFER_PARTS: readonly TransferPart[] = [
  itemsPart,
  habitsPart,
  filesPart,
  pagesPart,
  eventsPart,
  recordingsPart,
  agentPart,
];
