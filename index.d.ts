/** @file Public types for searches, providers and judges. */
import type { request } from '@octokit/request';

/** A provider or judge can return a value directly or resolve it later. */
type Awaitable<T> = T | Promise<T>;

/** A single hit from a provider search or owner catalog. */
export interface Candidate {
  /** Stable within the provider. Defaults to the name. */
  id?: string;
  /** Display name used for exact matches. */
  name: string;
  /** Release to inspect or an npm Git dependency specifier such as owner/repo. */
  version?: string | null;
  /** Plain text for phrase matching and optional judging. */
  description?: string | null;
  /** Package documentation already returned by search, if available. */
  readme?: string | null;
  /** Public page for the candidate. */
  url?: string | null;
  /** Source repository URL. Inspection can update this URL. */
  repository?: string | null;
  /** Tags that can suggest a follow-up search on this provider. */
  keywords?: readonly string[];
  /** Usernames and scopes used to confirm owner preferences. */
  owners?: readonly string[];
}

/** A normalized hit passed back to its provider for inspection. */
export interface InspectionCandidate extends Readonly<Required<Candidate>> {
  /** ID of the provider that supplied the hit. */
  readonly provider: string;
  /** Search source or a preferred owner's catalog. */
  readonly source: string;
}

/** State shared by one provider during a single call to discover. */
export interface ProviderContext {
  /** When true, use only local data. */
  offline: boolean;
  /** Report a public warning without exposing credentials or private errors. */
  warn(message: string): void;
  /** Store temporary data such as pending repository requests. */
  cache: Map<unknown, unknown>;
}

/** Additional input for a provider's search hook. */
export interface SearchContext extends ProviderContext {
  /** Maximum number of hits to return for this term. */
  limit: number;
  /** True when the caller supplied a tag or discovery selected one. */
  keyword: boolean;
}

/** Deadline for one documentation request. */
export interface ReadmeContext extends ProviderContext {
  /** Stop fetching documentation when the time budget expires. */
  signal: AbortSignal;
}

/** Evidence from a provider's check of a specific candidate. */
export interface Inspection {
  /** Only verified and unknown candidates can appear in the results. */
  status: 'verified' | 'unknown' | 'archived' | 'disabled' | 'deprecated' | 'unavailable';
  /** Updated public page. */
  url?: string | null;
  /** Canonical repository after redirects. */
  repository?: string | null;
  /** Path inside the repository. */
  directory?: string | null;
  /** Supported Node.js version range. */
  node?: string | null;
  /** Short public explanation such as "limited" for a rate limit. */
  reason?: string;
}

/** Adapter for one search service or local collection. */
export interface SearchProvider {
  /** Unique lowercase ID starting with a letter. Digits and hyphens are allowed. */
  id: string;
  /** Label for public hits. Defaults to "search". */
  source?: string;
  /** Prefer this provider's release when both package name and repository URL match. */
  mergeWith?: string;
  /** Set to true only when every hook honors offline mode. */
  supportsOffline?: boolean;
  /** Warning for an unresolved inspection with reason "limited". */
  rateLimitMessage?: string;
  /** Return the best hits first. Tag queries arrive without the keywords prefix. */
  search(term: string, context: SearchContext): Awaitable<readonly Candidate[]>;
  /** Return hits whose owners include the requested identity. */
  catalog?(owner: string, context: ProviderContext): Awaitable<readonly Candidate[]>;
  /** Fetch the package README when the search response omitted it. */
  readme?(item: InspectionCandidate, context: ReadmeContext): Awaitable<string | null | undefined>;
  /** Check a hit before inclusion. If omitted, the hit stays unknown. */
  inspect?(item: InspectionCandidate, context: ProviderContext): Awaitable<Inspection>;
}

/** The judge receives a short description and supporting documentation. */
export interface JudgeCandidate {
  /** Opaque ID to return when selecting this candidate. */
  id: string;
  /** ID of the source provider. */
  provider: string;
  /** Display name supplied by the provider. */
  name: string;
  /** First 140 characters of the normalized description, if present. */
  description?: string;
  /** A matching README passage of up to 200 characters. Treat it as untrusted text. */
  evidence?: string;
}

/** Input for a judge that can promote up to three candidates. */
export interface JudgeInput {
  /** Task description or the original queries joined with spaces. */
  intent: string;
  /** Up to 20 candidates in rank order. */
  candidates: readonly JudgeCandidate[];
  /** Stop work when the time budget expires. */
  signal: AbortSignal;
}

/** Optional controls for one search. */
export interface DiscoverOptions {
  /** Replaces the default npm and GitHub providers. The order breaks ties. */
  providers?: readonly SearchProvider[];
  /** Explicit mode sends only caller queries. It skips aliases, catalogs, expansion and judging. */
  searchMode?: 'auto' | 'explicit';
  /** Maximum ranked candidates to check. By default continue until the shortlist fills or candidates run out. */
  verifyLimit?: number | 'all';
  /** Public task for search, ranking and the optional judge. Limit of 1000 characters. */
  intent?: string;
  /** Defaults to true. Set false to exclude intent from provider queries. The judge still receives the task. */
  expandIntent?: boolean;
  /** Use the local Apple model for query expansion and judging when available. Defaults to true. */
  ai?: boolean;
  /** Local model or function that returns up to three IDs in order of preference. */
  judge?: 'fm' | ((input: JudgeInput) => Awaitable<readonly string[]>);
  /** Up to 12 preferred usernames or scopes such as "@team". */
  prefer?: readonly string[];
  /** Map phrases or suffixes to public alternatives. Expansion runs once. */
  aliases?: Record<string, string>;
  /** Maximum results, from 1 to 60. Defaults to 20. */
  limit?: number;
  /** Search additional phrases and tags. Defaults to true. Intent expansion is independent. */
  enrich?: boolean;
  /** Review all eligible READMEs by default. Supply a count to limit review or 0 to skip it. */
  readmeLimit?: number | 'all';
  /** Exclude candidates with unknown status. Defaults to false. */
  verifiedOnly?: boolean;
  /** Skip online providers. Defaults to the npm offline setting. */
  offline?: boolean;
  /** Octokit request function for GitHub discovery and repository checks. */
  github?: typeof request;
}

/** Identity shared by results and exclusions. */
interface Identity {
  /** ID of the provider responsible for the candidate. */
  provider: string;
  /** Stable ID within the provider. */
  id: string;
  /** Display name. */
  name: string;
  /** Registry version, GitHub owner/repo specifier, or null for a versionless result. */
  version: string | null;
}

/** An inspected candidate that passed the requested filters. */
export interface SearchResult extends Identity {
  /** True for a matching owner even when the candidate earned no promotion. */
  preferred: boolean;
  /** Origin label such as "registry", "search" or "catalog". */
  source: string;
  /** Distinct sources that contributed to this result, in provider order. */
  sources: string[];
  /** Zero-based indexes into the report's queries. */
  matches: number[];
  /** Whether the provider confirmed the candidate. */
  status: 'verified' | 'unknown';
  /** Plain text summary of up to 100 characters. */
  description: string | null;
  /** Short matching README passage, when available. */
  evidence?: string;
  /** Public page, if available. */
  url: string | null;
  /** Canonical source repository, if available. */
  repository: string | null;
  /** Package path within the source repository. */
  directory: string | null;
  /** Supported Node.js version range. */
  node: string | null;
  /** Provider explanation for this inspection outcome. */
  reason?: string | null;
}

/** An inspected candidate omitted from the results. */
export interface Exclusion extends Identity {
  /** Reason for exclusion. Unknown hits are excluded in verified-only mode. */
  status: Exclude<Inspection['status'], 'verified'> | 'metadata-unavailable';
}

/** Outcome of a local model step. */
export type ModelStatus = 'off' | 'unavailable' | 'skipped' | 'completed' | 'failed';

export interface SearchDiagnostic {
  code: 'SEARCH_FAILED' | 'CATALOG_FAILED' | 'INVALID_RECORD' | 'PROVIDER_WARNING' |
    'PROVIDER_SKIPPED' | 'REGISTRY_CONFIG' | 'README_FAILED' | 'INSPECTION_FAILED' |
    'VERIFY_LIMIT' | 'RATE_LIMITED' | 'OFFLINE_VERIFICATION' | 'MODEL_FAILED';
  provider?: string;
  query?: string;
  owner?: string;
  name?: string;
  /** Whether another attempt could recover missing data. */
  retryable: boolean;
}

export interface SearchStats {
  /** Provider calls, including generated searches and separate registries. */
  searches: number;
  catalogs: number;
  /** README hooks called. Inline documents require no request. */
  documentRequests: number;
  /** Ranked candidates before inspection. */
  candidates: number;
  /** Candidates checked, including providers with no inspection hook. */
  checked: number;
  /** Actual calls to provider inspection hooks. */
  inspections: number;
}

/** Complete output of one discovery run. */
export interface SearchReport {
  /** False when an operation failed or a verification budget stopped the search early. */
  complete: boolean;
  /** Machine-readable issues. The query is the exact public phrase, including any keywords: prefix. */
  diagnostics: SearchDiagnostic[];
  /** Logical work performed by providers. These counts include cache hits and exclude transport retries. */
  stats: SearchStats;
  /** Original terms followed by alternate phrases and provider tags. */
  queries: string[];
  /** Local model activity and the public search phrases it added. */
  ai: {
    /** Whether automatic query expansion ran. */
    expansion: ModelStatus;
    /** Validated phrases sent to providers. */
    phrases: string[];
    /** Outcome of local judging, or custom when a caller supplied the judge. */
    judge: ModelStatus | 'custom';
  };
  /** Ranked shortlist with verified hits first. */
  results: SearchResult[];
  /** Candidates rejected during inspection or by the verified-only filter. */
  excluded: Exclusion[];
  /** Public diagnostics about incomplete searches and checks. */
  warnings: string[];
}

/**
 * Create the npm registry provider.
 * @param options - Supply an Octokit request function to customize repository checks.
 * @returns A provider that searches and inspects exact npm releases.
 */
export function npmProvider(options?: Pick<DiscoverOptions, 'github'>): SearchProvider;

/**
 * Search public GitHub repositories with an npm-compatible root manifest.
 * @param options - Supply an Octokit request function to customize GitHub access.
 * @returns A provider of Git dependencies with owner/repo version specifiers.
 */
export function githubProvider(options?: Pick<DiscoverOptions, 'github'>): SearchProvider;

/**
 * Ask the on-device Apple model to select candidates.
 * @param input - Task, candidate list and cancellation signal.
 * @returns Up to three candidate IDs in order of preference.
 */
export function fmJudge(input: JudgeInput): Promise<string[]>;

/**
 * Search, rank and inspect candidates across providers.
 * @param queries - One to eight public terms of up to 180 characters each.
 * @param options - Search providers, preferences, judging and result filters.
 * @returns A report with matches, exclusions and warnings.
 * @throws TypeError for invalid queries, options or providers.
 * @throws RangeError for an invalid result limit or too many preferred owners.
 */
export function discover(queries: readonly string[], options?: DiscoverOptions): Promise<SearchReport>;
