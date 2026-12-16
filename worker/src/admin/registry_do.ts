import { DurableObject } from 'cloudflare:workers';
import type { PublicConfigResponse } from '../protocol/protocol';
import type { RoomEnv } from '../room/room_do';
import {
  AdminRegistryStore,
  type AuditLogInput,
  type AuditLogItem,
  type DashboardStats,
  type MatchIndexItem,
  type MatchSummaryInput,
  type RoomIndexItem,
  type RoomSummaryInput,
  type RoomTimingOverrides,
  type SqlExecutorLike,
  type SystemSettings,
} from './registry_store';

export type {
  AuditLogInput,
  AuditLogItem,
  DashboardStats,
  MatchIndexItem,
  MatchSummaryInput,
  RoomIndexItem,
  RoomSummaryInput,
  RoomTimingOverrides,
  SystemSettings,
};

/** Singleton Durable Object ('global') storing cross-room indexes, runtime config, and audit logs. */
export class AdminRegistryDurableObject extends DurableObject<RoomEnv> {
  private readonly store: AdminRegistryStore;

  constructor(ctx: DurableObjectState, env: RoomEnv) {
    super(ctx, env);
    this.store = new AdminRegistryStore(ctx.storage.sql as unknown as SqlExecutorLike);
  }

  async upsertRoomSummary(input: RoomSummaryInput): Promise<void> {
    this.store.upsertRoomSummary(input);
  }

  async markRoomClosed(code: string, reason: string, closedAt?: string): Promise<void> {
    this.store.markRoomClosed(code, reason, closedAt);
  }

  async upsertMatchSummary(input: MatchSummaryInput): Promise<void> {
    this.store.upsertMatchSummary(input);
  }

  async getPublicConfig(): Promise<PublicConfigResponse> {
    return this.store.getPublicConfig();
  }

  async getSystemSettings(): Promise<SystemSettings> {
    return this.store.getSystemSettings();
  }

  async updateSystemSettings(next: SystemSettings): Promise<SystemSettings> {
    return this.store.updateSystemSettings(next);
  }

  async resetSystemSettings(): Promise<SystemSettings> {
    return this.store.resetSystemSettings();
  }

  async getDashboardStats(): Promise<DashboardStats> {
    return this.store.getDashboardStats();
  }

  async listRooms(params: { status?: string; q?: string; limit?: number; offset?: number }): Promise<{
    items: RoomIndexItem[];
    total: number;
  }> {
    return this.store.listRooms(params);
  }

  async listMatches(params: { status?: string; q?: string; limit?: number; offset?: number }): Promise<{
    items: MatchIndexItem[];
    total: number;
  }> {
    return this.store.listMatches(params);
  }

  async listAuditLogs(params: { action?: string; limit?: number; offset?: number }): Promise<{
    items: AuditLogItem[];
    total: number;
  }> {
    return this.store.listAuditLogs(params);
  }

  async appendAuditLog(entry: AuditLogInput): Promise<number> {
    return this.store.appendAuditLog(entry);
  }

  async checkLoginRateLimit(
    key: string,
    nowMs?: number,
  ): Promise<{ allowed: boolean; retryAfterSec: number }> {
    return this.store.checkLoginRateLimit(key, nowMs);
  }

  async recordLoginResult(key: string, success: boolean, nowMs?: number): Promise<void> {
    this.store.recordLoginResult(key, success, nowMs);
  }

  async getAuthState(): Promise<{ passwordHashOverride: string; sessionEpoch: number }> {
    return this.store.getAuthState();
  }

  async updatePasswordOverride(hash: string): Promise<number> {
    return this.store.updatePasswordOverride(hash);
  }

  async bumpSessionEpoch(): Promise<number> {
    return this.store.bumpSessionEpoch();
  }
}
