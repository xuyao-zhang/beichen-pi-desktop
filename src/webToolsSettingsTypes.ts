import type { WebToolFailure, WebToolsPolicy } from "../electron/web-tools/contracts";
import type { Locale } from "./types";

export interface WebToolsSettings {
  revision: number;
  policy: WebToolsPolicy;
  secureStorage: boolean;
  credentials: Array<{ id: string; label: string; origin: string }>;
  credentialAliases: string[];
}

export type WebToolsCheck =
  | { cancelled: true }
  | (WebToolFailure & { elapsedMs: number })
  | { ok: true; kind: "search"; elapsedMs: number; resultCount: number }
  | { ok: true; kind: "fetch"; elapsedMs: number; status: number; contentType: string };

export interface WebToolsSettingsApi {
  inspect(): Promise<WebToolsSettings>;
  save(input: { revision: number; policy: WebToolsPolicy }): Promise<WebToolsSettings>;
  diagnostic(input: { kind: "search" | "fetch"; revision: number; locale: Locale; url?: string }): Promise<WebToolsCheck>;
  importCredential(input: { alias: string; revision: number; locale: Locale }): Promise<WebToolsSettings | { cancelled: true }>;
}
