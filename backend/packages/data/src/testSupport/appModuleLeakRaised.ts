import type { AppModuleLeakData, AppModuleLeakWorld } from "./appModuleLeakFixtures.js";
import {
  failHeartbeat,
  raiseAtProject,
  type RaisedAtHeartbeat,
  type RaisedAtProject,
} from "./raisedProblemFixtures.js";

/**
 * What failed at an app module's system project and at the heartbeat of the agent's project that watches its database:
 * the problems and notifications of the failed fire, the failed reply in its tick thread, the failed run and the
 * guidance drift finding, written through the code that raises them while the app module is on.
 */
export interface AppModuleLeakRaised {
  /**
   * The failed fire of the system project's heartbeat and the failed reply in its tick thread, a failed run of the
   * project, an active and a dismissed finding; `null` for an app module without a system project.
   */
  project: RaisedAtProject | null;
  /** The failed fire and reply of the heartbeat of the agent's project, a visible project, whose rule names the database. */
  watching: RaisedAtHeartbeat;
  /** The names of the two failing heartbeats, which their tick threads and notifications carry. */
  heartbeatNames: string[];
}

/**
 * Raises on top of what `seedAppModuleLeakData` wrote: it uses the system project's daily heartbeat and its guidance, if
 * there is a system project, and the watching heartbeat. The heartbeats fail once, so call it once per app module.
 */
export async function seedAppModuleLeakRaised(
  world: AppModuleLeakWorld,
  data: AppModuleLeakData,
): Promise<AppModuleLeakRaised> {
  const project = data.system
    ? await raiseAtProject(world, { id: data.system.project.id, heartbeatId: data.system.heartbeatId })
    : null;
  const watching = await failHeartbeat(world, {
    id: data.watchingHeartbeatId,
    projectItemId: world.agent.projectItemId,
  });
  const { rows } = await world.adminPool.query<{ name: string }>(
    "SELECT name FROM project_heartbeats WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY name",
    [world.tenantId, [...(data.system ? [data.system.heartbeatId] : []), data.watchingHeartbeatId]],
  );
  return { project, watching, heartbeatNames: rows.map((row) => row.name) };
}
