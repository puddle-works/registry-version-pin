/**
 * @puddleworks/registry-version-pin — Newest package version past the age cooldown
 *
 * For one npm or JSR package, return the newest version that is not yanked, deprecated or a prerelease and was published at least N days ago, with its publish date, and the newest version overall when that is younger.
 *
 * Output: One result: the chosen version and its publish date; the newest version overall and its date when that is younger than the cooldown; the line "No version is old enough yet." when none qualifies; or a not-found message for a package that does not exist.
 *
 * Out of scope:
 * - Changing any file: deno.json, package.json, lock files and import specifiers are not edited
 * - Scanning a repository for unpinned specifiers (a separate request)
 * - Private registries and registries other than npm and JSR
 * - Vulnerability or licence checks
 *
 * Built by puddleworks-factory from the app spec `registry-version-pin`.
 * It reads only the public npm registry (registry.npmjs.org) and JSR
 * (jsr.io), needs no credentials and changes nothing but its own result.
 *
 * @module
 */
import { z } from "npm:zod@4";

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({
  registry: z.string().min(1).describe("Which registry to read: npm or jsr."),
  package: z.string().min(1).describe(
    "The package name: scope/name with or without the leading @ (anthropic-ai/sdk, @swamp-club/swamp-testing), or a plain npm name. JSR packages are always scope/name.",
  ),
  days: z.number().int().min(0).describe(
    "The cooldown in whole days, 0 or more: a version must have been published at least this long ago, compared with now in UTC.",
  ),
});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/** One answer line, and the facts it was built from. Every run gives exactly one. */
export const ItemSchema = z.object({
  registry: z.string().describe(
    "The registry read, npm or jsr (or the unknown name given).",
  ),
  package: z.string().describe(
    "The package, as read: @scope/name, or a plain npm name.",
  ),
  found: z.boolean().describe("False when the registry has no such package."),
  version: z.string().nullable().describe(
    "The chosen version: the newest usable one at least the cooldown old.",
  ),
  publishedAt: z.string().nullable().describe(
    "When the chosen version was published (ISO 8601, UTC).",
  ),
  newestVersion: z.string().nullable().describe(
    "The newest usable version, only when it is not the chosen one.",
  ),
  newestPublishedAt: z.string().nullable().describe(
    "When the newest version was published (ISO 8601, UTC).",
  ),
  text: z.string().describe("The answer, as one line."),
});
/** One answer line. */
export type Item = z.infer<typeof ItemSchema>;

/**
 * One run's result. One result: the chosen version and its publish date; the newest version overall and its date when that is younger than the cooldown; the line "No version is old enough yet." when none qualifies; or a not-found message for a package that does not exist.
 */
export const ResultSchema = z.object({
  args: RunArgsSchema,
  items: z.array(ItemSchema),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

/** The line given when versions exist but none is old enough (AC4). */
export const NONE_OLD_ENOUGH = "No version is old enough yet.";

/** How long one registry request may take, so a recipe answers inside its 10 s. */
export const TIMEOUT_MS = 8000;

const DAY_MS = 86_400_000;
const RELEASE = /^(\d+)\.(\d+)\.(\d+)(?:\+[0-9A-Za-z.-]+)?$/;
const PART = /^[a-z0-9][a-z0-9._-]*$/i;

/** One version as a registry lists it. */
export interface VersionInfo {
  /** The version string, such as 1.2.3. */
  version: string;
  /** When it was published (ISO 8601), or null when the registry gives no time. */
  publishedAt: string | null;
  /** True when it is deprecated (npm) or yanked (JSR). */
  withdrawn: boolean;
}

/** What `pick` found. */
export interface Picked {
  /** The newest usable version published at or before the cutoff, if any. */
  chosen: VersionInfo | null;
  /** The newest usable version overall, if any. */
  newest: VersionInfo | null;
}

/** The numeric parts of a release version, or null for a prerelease or anything that is not semver. */
function release(v: string): [number, number, number] | null {
  const m = RELEASE.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Semver order of two release versions; publish time only breaks a tie. */
function compare(a: VersionInfo, b: VersionInfo): number {
  const x = release(a.version)!, y = release(b.version)!;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return Date.parse(a.publishedAt!) - Date.parse(b.publishedAt!);
}

/**
 * Pick the newest usable version at least `days` old at `now` (ms since the
 * epoch, UTC), and the newest usable version overall. Usable means a release
 * (no prerelease), with a publish time, and not deprecated or yanked. Newest
 * is by semver, so a backport published later never counts as newer.
 */
export function pick(
  versions: VersionInfo[],
  days: number,
  now: number,
): Picked {
  const usable = versions
    .filter((v) =>
      !v.withdrawn && release(v.version) && v.publishedAt &&
      !Number.isNaN(Date.parse(v.publishedAt))
    )
    .sort(compare);
  const cutoff = now - days * DAY_MS;
  const old = usable.filter((v) => Date.parse(v.publishedAt!) <= cutoff);
  return { chosen: old.at(-1) ?? null, newest: usable.at(-1) ?? null };
}

/** Fetch, as the run uses it: swapped for a fake in tests. */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** What `run` reaches outside itself. */
export interface Deps {
  /** Fetch to use; defaults to the global fetch. */
  fetch?: Fetch;
  /** The clock, in ms since the epoch; defaults to Date.now. */
  now?: () => number;
}

type Registry = "npm" | "jsr";
const LABEL: Record<Registry, string> = { npm: "npm", jsr: "JSR" };

/** The package as `@scope/name` or a plain name, and its scope and name; null if it is no package name. */
function normalise(
  input: string,
  lowerCase: boolean,
): { shown: string; scope: string | null; name: string } | null {
  const p = lowerCase ? input.trim().toLowerCase() : input.trim();
  const parts = p.replace(/^@/, "").split("/");
  if (parts.length > 2 || !parts.every((x) => PART.test(x))) return null;
  if (parts.length === 1) {
    return p.startsWith("@") ? null : { shown: p, scope: null, name: p };
  }
  return { shown: `@${parts[0]}/${parts[1]}`, scope: parts[0], name: parts[1] };
}

/** GET a registry document as JSON; null on 404. Other failures are thrown as one-line errors. */
async function getJson(
  fetch: Fetch,
  registry: Registry,
  url: string,
  shown: string,
): Promise<unknown | null> {
  const label = LABEL[registry];
  try {
    const res = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new RegistryError(
        `${label} answered HTTP ${res.status} for ${shown}.`,
      );
    }
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new RegistryError(
        `${label} answered with something that is not JSON for ${shown}.`,
      );
    }
  } catch (e) {
    if (e instanceof RegistryError) throw new Error(e.message);
    if (
      e instanceof DOMException &&
      (e.name === "TimeoutError" || e.name === "AbortError")
    ) {
      throw new Error(
        `${LABEL[registry]} did not answer within ${
          TIMEOUT_MS / 1000
        } seconds.`,
      );
    }
    throw new Error(
      `Could not reach ${LABEL[registry]}: ${
        e instanceof Error ? e.message : String(e)
      }`,
    );
  }
}

/** A failure getJson has already put in one line. */
class RegistryError extends Error {}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/** The versions an npm document lists, from its `versions` (never from `time`'s other keys); null if it has none. */
function npmVersions(doc: unknown): VersionInfo[] | null {
  if (!isObj(doc) || !isObj(doc.versions)) return null;
  const time = isObj(doc.time) ? doc.time : {};
  return Object.entries(doc.versions).map(([version, meta]) => ({
    version,
    publishedAt: typeof time[version] === "string"
      ? time[version] as string
      : null,
    withdrawn: isObj(meta) && typeof meta.deprecated === "string" &&
      meta.deprecated !== "",
  }));
}

/** The versions a JSR meta.json lists; null if it has none. */
function jsrVersions(doc: unknown): VersionInfo[] | null {
  if (!isObj(doc) || !isObj(doc.versions)) return null;
  return Object.entries(doc.versions).map(([version, meta]) => ({
    version,
    publishedAt: isObj(meta) && typeof meta.createdAt === "string"
      ? meta.createdAt
      : null,
    withdrawn: isObj(meta) && meta.yanked === true,
  }));
}

const day = (iso: string) => new Date(iso).toISOString().slice(0, 10);
const iso = (
  v: VersionInfo | null,
) => (v ? new Date(v.publishedAt!).toISOString() : null);

/**
 * For one npm or JSR package, return the newest version that is not yanked, deprecated or a prerelease and was published at least N days ago, with its publish date, and the newest version overall when that is younger.
 *
 * Always one item. A package the registry doesn't have is an item with
 * `found: false`, never an error; a registry that fails or doesn't answer in
 * time fails the run with a one-line message.
 */
export async function run(
  args: RunArgs,
  _settings: GlobalArgs,
  deps: Deps = {},
): Promise<Item[]> {
  const fetch = deps.fetch ?? globalThis.fetch;
  const now = (deps.now ?? Date.now)();
  const registry = args.registry.trim().toLowerCase();
  // npm names are case-sensitive (JSONStream is not jsonstream); JSR's are lower case.
  const pkg = normalise(args.package, registry === "jsr");
  const shown = pkg?.shown ?? args.package.trim();
  const item = (
    found: boolean,
    text: string,
    p: Picked = { chosen: null, newest: null },
  ): Item => ({
    registry,
    package: shown,
    found,
    version: p.chosen?.version ?? null,
    publishedAt: iso(p.chosen),
    newestVersion: p.newest?.version ?? null,
    newestPublishedAt: iso(p.newest),
    text,
  });
  if (registry !== "npm" && registry !== "jsr") {
    return [item(false, `Only npm and JSR are read, not ${registry}.`)];
  }
  const label = LABEL[registry];
  const notFound = () => [item(false, `${shown} was not found on ${label}.`)];
  if (!pkg || (registry === "jsr" && !pkg.scope)) return notFound();

  const url = registry === "npm"
    ? `https://registry.npmjs.org/${
      pkg.scope ? `@${pkg.scope}%2f${pkg.name}` : pkg.name
    }`
    : `https://jsr.io/@${pkg.scope}/${pkg.name}/meta.json`;
  const doc = await getJson(fetch, registry, url, shown);
  const versions = doc === null
    ? null
    : registry === "npm"
    ? npmVersions(doc)
    : jsrVersions(doc);
  if (!versions) return notFound();

  const p = pick(versions, args.days, now);
  if (!p.newest) {
    return [
      item(
        true,
        `${shown} on ${label} has no version that is not deprecated, yanked or a prerelease.`,
      ),
    ];
  }
  if (!p.chosen) {
    return [item(true, NONE_OLD_ENOUGH, { chosen: null, newest: p.newest })];
  }
  const newer = p.newest.version !== p.chosen.version ? p.newest : null;
  let text = `${shown} on ${label}: ${p.chosen.version}, published ${
    day(p.chosen.publishedAt!)
  }.`;
  if (newer) {
    text += ` Newest is ${newer.version}, published ${
      day(newer.publishedAt!)
    }, younger than ${args.days} ${args.days === 1 ? "day" : "days"}.`;
  }
  return [item(true, text, { chosen: p.chosen, newest: newer })];
}

/** What the run method calls. Tests swap `run` here to check the wiring without the real behaviour. */
export const behaviour = { run };

interface MethodContext {
  globalArgs: GlobalArgs;
  logger?: {
    info: (message: string, properties?: Record<string, unknown>) => void;
  };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** The `@puddleworks/registry-version-pin` model: one `run` method that writes one result. */
export const model = {
  type: "@puddleworks/registry-version-pin",
  version: "2026.12.10.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    result: {
      description:
        'One result: the chosen version and its publish date; the newest version overall and its date when that is younger than the cooldown; the line "No version is old enough yet." when none qualifies; or a not-found message for a package that does not exist.',
      schema: ResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
  },
  methods: {
    run: {
      description:
        "For one npm or JSR package, return the newest version that is not yanked, deprecated or a prerelease and was published at least N days ago, with its publish date, and the newest version overall when that is younger.",
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext) => {
        context.logger?.info(
          "Reading {package} on {registry}, cooldown {days} days",
          {
            registry: args.registry,
            package: args.package,
            days: args.days,
          },
        );
        const items = await behaviour.run(args, context.globalArgs);
        context.logger?.info("Answered: {text}", {
          text: items[0]?.text ?? "",
        });
        const result: Result = { args, items, ranAt: new Date().toISOString() };
        const handle = await context.writeResource("result", "result", result);
        return { dataHandles: [handle] };
      },
    },
  },
};
