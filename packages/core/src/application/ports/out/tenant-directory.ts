/** Driven port: lists every tenant id, so background work can run tenant by tenant under RLS. */
export interface TenantDirectory {
  listTenantIds(): Promise<string[]>
}
