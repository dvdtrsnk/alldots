import type { RouteMatrixEntry } from "../routeMatrix.js";
import { EXAMPLE_ID } from "./exampleId.js";

export const TASKS_ROUTES: RouteMatrixEntry[] = [
  // prettier-ignore
  { name: "task recurrence set", method: "PUT", path: `/api/tasks/${EXAMPLE_ID}/recurrence`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "task series edit", method: "PATCH", path: `/api/tasks/series/${EXAMPLE_ID}`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "task recurrence clear", method: "DELETE", path: `/api/tasks/${EXAMPLE_ID}/recurrence`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "task recurrence skip", method: "POST", path: `/api/tasks/${EXAMPLE_ID}/recurrence/skip`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "task habit enable", method: "PUT", path: `/api/tasks/series/${EXAMPLE_ID}/habit`, surface: "api", public: false, tenancy: "tenant", space: "read" },
  // prettier-ignore
  { name: "task habit disable", method: "DELETE", path: `/api/tasks/series/${EXAMPLE_ID}/habit`, surface: "api", public: false, tenancy: "tenant", space: "read" },
  // prettier-ignore
  { name: "habits list", method: "GET", path: "/api/habits", surface: "api", public: false, tenancy: "tenant", space: "read" },
  // prettier-ignore
  { name: "habit detail", method: "GET", path: `/api/habits/${EXAMPLE_ID}`, surface: "api", public: false, tenancy: "tenant", space: "read" },
  // prettier-ignore
  { name: "task occurrence materialize", method: "POST", path: `/api/tasks/series/${EXAMPLE_ID}/occurrences/2026-10-25`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "task host event put", method: "PUT", path: `/api/tasks/${EXAMPLE_ID}/host-events/${EXAMPLE_ID}`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "task complete in event", method: "PUT", path: `/api/tasks/${EXAMPLE_ID}/completed-in-event/${EXAMPLE_ID}`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "task host event remove", method: "DELETE", path: `/api/tasks/${EXAMPLE_ID}/host-events/${EXAMPLE_ID}`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "task day time set", method: "PUT", path: `/api/tasks/${EXAMPLE_ID}/day-time/2026-10-16`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "task host events clear", method: "DELETE", path: `/api/tasks/${EXAMPLE_ID}/host-events`, surface: "api", public: false, tenancy: "tenant", space: "write" },
];
