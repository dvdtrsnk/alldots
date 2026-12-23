import { vi } from "vitest";
import type { TenantExport } from "../api/accountOperations.js";
import type {
  OwnSpaceInvitation,
  PendingSpaceInvitation,
  Space,
  SpaceMember,
  SpaceOperations,
} from "../api/spaceOperations.js";

export function makeSpace(overrides: Partial<Space> = {}): Space {
  return {
    id: "0d0b2f55-8f7f-4a6f-9c2e-0a5a1d7f3c11",
    role: "owner",
    timezone: "Europe/Prague",
    name: "Home",
    locale: "en",
    color: null,
    icon: null,
    ...overrides,
  };
}

export function makeMember(overrides: Partial<SpaceMember> = {}): SpaceMember {
  return {
    userId: "6c1f6a0e-3b57-4d3e-9a54-0f8f0a3b7d21",
    displayName: "Alex Example",
    email: "alex@example.test",
    role: "editor",
    state: "active",
    ...overrides,
  };
}

export function makePendingInvitation(overrides: Partial<PendingSpaceInvitation> = {}): PendingSpaceInvitation {
  return {
    id: "a1b2c3d4-0000-4000-8000-000000000001",
    email: "new@example.test",
    role: "viewer",
    createdAt: "2026-12-01T10:00:00.000Z",
    expiresAt: "2026-12-15T10:00:00.000Z",
    ...overrides,
  };
}

export function makeOwnInvitation(overrides: Partial<OwnSpaceInvitation> = {}): OwnSpaceInvitation {
  return {
    id: "a1b2c3d4-0000-4000-8000-0000000000aa",
    spaceName: "Family",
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

/** Every call resolves with an empty answer unless a test overrides it. */
export function makeSpaceOperations(overrides: Partial<SpaceOperations> = {}): SpaceOperations {
  return {
    listSpaces: vi.fn(async (): Promise<Space[]> => []),
    createSpace: vi.fn(async (name: string) => makeSpace({ name })),
    updateSpace: vi.fn(async () => makeSpace()),
    deleteSpace: vi.fn(async () => undefined),
    listMembers: vi.fn(async (): Promise<SpaceMember[]> => []),
    inviteMember: vi.fn(async () => undefined),
    listInvitations: vi.fn(async (): Promise<PendingSpaceInvitation[]> => []),
    revokeInvitation: vi.fn(async () => undefined),
    changeMemberRole: vi.fn(async () => undefined),
    removeMember: vi.fn(async () => undefined),
    transferOwnership: vi.fn(async () => undefined),
    leaveSpace: vi.fn(async () => undefined),
    listOwnInvitations: vi.fn(async (): Promise<OwnSpaceInvitation[]> => []),
    acceptInvitation: vi.fn(async () => undefined),
    declineInvitation: vi.fn(async () => undefined),
    feedLinkStatus: vi.fn(async () => ({ active: false, createdAt: null })),
    replaceFeedLink: vi.fn(async () => ({
      path: "/api/calendar/feeds/token-1",
      createdAt: "2026-12-10T08:00:00.000Z",
    })),
    revokeFeedLink: vi.fn(async () => undefined),
    listExports: vi.fn(async (): Promise<TenantExport[]> => []),
    requestExport: vi.fn(async () => makeExport({ status: "pending" })),
    exportDownloadUrl: vi.fn(
      (spaceId: string, exportId: string) => `/api/spaces/${spaceId}/api/account/exports/${exportId}/download`,
    ),
    ...overrides,
  };
}
