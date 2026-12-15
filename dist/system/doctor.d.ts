import { type InferredProfile } from '../config/infer.js';
import { type LoadedConfig } from '../config/load.js';
import type { HarnessConfig } from '../config/schema.js';
import type { ConfigError, RoleName } from '../contracts/header.js';
import type { ToolContext } from '../registry/tools.js';
export interface DoctorReport {
    profile: InferredProfile;
    layers: LoadedConfig['layers'];
    errors: ConfigError[];
    deprecations: string[];
    roles: Record<RoleName, string[] | 'unwired'>;
    kits: Array<{
        name: string;
        dir: string;
        docs: number;
        rules: number;
    }>;
    environments: NonNullable<HarnessConfig['environments']>;
    team: TeamHealth;
    build: {
        dist: boolean;
        version: string | null;
        matches: boolean;
    };
    proposed_repo_config: string;
}
/**
 * The team store as this machine sees it, from local files and local git only (never the network): where it is,
 * the remote it syncs with (credentials hidden, R54), who writes as whom, commits not pushed yet, when a fetch was
 * last tried, whether the write lock is held, and why sync is stuck, if it is.
 */
export interface TeamHealth {
    /** The store folder (`team.path`, or HARNESS_VAULT), home-relative. */
    path: string;
    /** Whether a store (a git repository) is there. */
    store: boolean;
    /** The store's `origin`, credentials hidden; null for a solo store or no store. */
    remote: string | null;
    /** The config sets `team.remote`, but this store has no origin: the machine has not joined (R34), never solo. */
    notJoined: boolean;
    /** `team.remote` from the config, credentials hidden. */
    configuredRemote: string | null;
    /** When not joined, the command that joins, as `team status` prints it; null when the url may hold a credential. */
    joinCommand: string | null;
    /** Who writes: email and display name as the tools resolve them; both null when no email is set. */
    identity: {
        email: string | null;
        name: string | null;
    };
    /** Local commits the team remote does not have yet. */
    pending: number;
    /** When this machine last tried a fetch (ISO), or null. */
    lastFetch: string | null;
    /** Whether a live process holds the store's write lock right now. */
    lockHeld: boolean;
    /** Why sync refuses what it fetched (R73, R75), or null. */
    syncRefusal: string | null;
}
/** YAML for a `.harness.yaml` built from the inferred profile. */
export declare function proposeRepoConfig(profile: InferredProfile): string;
/** Read-only health and configuration report for the current checkout. */
export declare function runDoctor(ctx: ToolContext): DoctorReport;
export declare function renderDoctor(r: DoctorReport): string;
/** `key.path → layer` for every leaf of the merged config. */
export declare function provenance(ctx: ToolContext): Record<string, string>;
