import type { EcosystemPreview, McpServerStatus } from "../electron/ecosystem/contracts";

export function selectedImports(preview: EcosystemPreview, selected: ReadonlySet<string>) {
  return preview.candidates.map(({ id }) => id).filter((id) => selected.has(id)).slice(0, 128);
}

export function canEnableMcp(status: McpServerStatus) {
  return !status.item.enabled && (status.item.transport === "stdio" || Boolean(status.item.endpointOrigin));
}

export function listedMcpPermissions(status: McpServerStatus) {
  const current = new Map(status.tools?.map((tool) => [tool.name, tool]));
  const grants = new Set(status.approvedTools);
  return [...new Set([...current.keys(), ...grants])].map((name) => ({
    name, enabled: current.has(name) ? Boolean(current.get(name)?.enabled) : status.connection !== "connected" && grants.has(name),
    ...(status.connection === "connected" && grants.has(name) && !current.get(name)?.enabled ? { stale: true } : {}),
    definitionHash: current.get(name)?.definitionHash,
    canEnable: status.item.enabled && status.connection === "connected" && current.get(name)?.enabled === false &&
      /^[a-f0-9]{64}$/.test(current.get(name)?.definitionHash ?? ""),
    canRevoke: status.item.enabled && grants.has(name),
  }));
}

export function initialEnvironmentGrants(status: McpServerStatus) {
  const declared = new Set(status.item.environmentVariables ?? []);
  return new Set((status.item.environmentGrants ?? []).filter((name) => declared.has(name)));
}
