import { vi } from "vitest";
import type { TenantExport } from "../api/accountOperations.js";
import type {
  ProjectInvitation,
  ProjectSharingState,
  SharedProject,
  SharedProjectMember,
  SharedProjectOperations,
} from "../api/sharedProjectOperations.js";

export function makeSharedProject(overrides: Partial<SharedProject> = {}): SharedProject {
  return {
    spaceId: "0d0b2f55-8f7f-4a6f-9c2e-0a5a1d7f3c11",
    projectId: "2f8e1c3a-9d74-4b6f-8e2a-5c1d7a9b4e60",
    name: "Cottage repair",
    role: "owner",
    ...overrides,
  };
}

export function makeSharedProjectMember(overrides: Partial<SharedProjectMember> = {}): SharedProjectMember {
  return { userId: "6c1f6a0e-3b57-4d3e-9a54-0f8f0a3b7d21", state: "active", ...overrides };
}

export function makeProjectInvitation(overrides: Partial<ProjectInvitation> = {}): ProjectInvitation {
  return {
    id: "a1b2c3d4-0000-4000-8000-0000000000aa",
    project: { id: "2f8e1c3a-9d74-4b6f-8e2a-5c1d7a9b4e60", name: "Cottage repair" },
    inviterName: "Sam Owner",
    role: "editor",
    createdAt: "2026-12-01T10:00:00.000Z",
    expiresAt: "2026-12-15T10:00:00.000Z",
    ...overrides,
  };
}

export function makeExport(overrides: Partial<TenantExport> = {}): TenantExport {
  return {
    id: "export-1",
    status: "ready",
    createdAt: "2026-10-18T10:00:00.000Z",
    completedAt: "2026-10-18T10:05:00.000Z",
    expiresAt: "2026-10-25T10:05:00.000Z",
    byteSize: 2048,
    ...overrides,
  };
}

/** Every list is empty and every project is shared, unless a test overrides the call. */
export function makeSharedProjectOperations(overrides: Partial<SharedProjectOperations> = {}): SharedProjectOperations {
  return {
    listSharedProjects: vi.fn(async (): Promise<SharedProject[]> => []),
    listMembers: vi.fn(async (): Promise<SharedProjectMember[]> => []),
    sharingState: vi.fn(async (): Promise<ProjectSharingState> => "shared"),
    endSharing: vi.fn(async (): Promise<ProjectSharingState> => "ending"),
    leaveProject: vi.fn(async () => undefined),
    listInvitations: vi.fn(async (): Promise<ProjectInvitation[]> => []),
    acceptInvitation: vi.fn(async () => undefined),
    declineInvitation: vi.fn(async () => undefined),
    listExports: vi.fn(async (): Promise<TenantExport[]> => []),
    requestExport: vi.fn(async () => makeExport({ status: "pending" })),
    exportDownloadUrl: vi.fn(
      (spaceId: string, exportId: string) => `/api/spaces/${spaceId}/api/account/exports/${exportId}/download`,
    ),
    ...overrides,
  };
}
