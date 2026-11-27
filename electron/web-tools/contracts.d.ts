export interface WebToolsScope {
  root: string;
  sessionId: string;
  taskId?: string;
}

export interface WebFetchGrant {
  origin: string;
  pathPrefix?: string;
  allowLoopback?: boolean;
}

export interface WebSearchConfiguration {
  provider: "searxng";
  endpoint: string;
  allowLoopback?: boolean;
  credentialId?: string;
}

export interface WebToolsPolicy {
  fetch?: WebFetchGrant[];
  search?: WebSearchConfiguration;
}

export interface WebSearchInput {
  query: string;
  limit?: number;
  language?: string;
}

export interface WebFetchInput {
  url: string;
  maxCharacters?: number;
}

export type WebToolFailure = {
  ok: false;
  issue: "invalid_input" | "scope_changed" | "not_configured" | "origin_denied" | "path_denied" |
    "address_denied" | "dns_failed" | "credential_unavailable" | "redirect_denied" | "http_status" |
    "network_failed" | "timed_out" | "cancelled" | "content_type" | "content_encoding" |
    "content_too_large" | "invalid_response" | "busy";
  status?: number;
};

export interface WebEvidenceLink { url: string; title: string }
export interface WebSearchSource extends WebEvidenceLink {
  snippet: string;
  engines: string[];
}

export type WebSearchResult = WebToolFailure | {
  ok: true;
  kind: "web-search-evidence";
  provider: "searxng";
  searchedAt: string;
  sources: WebSearchSource[];
  truncated: boolean;
};

export type WebFetchResult = WebToolFailure | {
  ok: true;
  kind: "web-fetch-evidence";
  source: {
    requestedUrl: string;
    finalUrl: string;
    retrievedAt: string;
    status: number;
    contentType: string;
    redirectCount: number;
  };
  title?: string;
  text: string;
  links: WebEvidenceLink[];
  truncated: boolean;
};

export interface WebToolsCapabilities {
  search?: { provider: "searxng"; origin: string };
  fetch: { origin: string; pathPrefix: string }[];
}
