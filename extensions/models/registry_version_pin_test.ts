/**
 * Tests for @puddleworks/registry-version-pin.
 *
 * Run with the "Test it" command in README.md.
 *
 * @module
 */
import { assert, assertEquals } from "jsr:@std/assert@1.0.19";
import { assertSpyCallArgs, stub } from "jsr:@std/testing@1.0.21/mock";
import {
  behaviour,
  type GlobalArgs,
  GlobalArgsSchema,
  model,
  ResultSchema,
  RunArgsSchema,
} from "./registry_version_pin.ts";

/** Values for the required inputs. */
const REQUIRED = { registry: "example", package: "example", days: 2 };

/**
 * Placeholders that only need to pass the schema: these tests stub `run`.
 * Tests of the real behaviour call `run` with working settings of their own.
 */
const SETTINGS: GlobalArgs = {};

Deno.test("model type matches the app spec", () => {
  assertEquals(model.type, "@puddleworks/registry-version-pin");
});

Deno.test("run arguments are exactly the specification inputs", () => {
  assertEquals(Object.keys(RunArgsSchema.shape).sort(), [
    "days",
    "package",
    "registry",
  ]);
});

Deno.test("run arguments apply the specification defaults", () => {
  assertEquals(RunArgsSchema.parse(REQUIRED), { ...REQUIRED });
});

Deno.test("run arguments require registry", () => {
  assertEquals(
    RunArgsSchema.safeParse({ ...REQUIRED, registry: undefined }).success,
    false,
  );
});

Deno.test("run arguments require package", () => {
  assertEquals(
    RunArgsSchema.safeParse({ ...REQUIRED, package: undefined }).success,
    false,
  );
});

Deno.test("run arguments require days", () => {
  assertEquals(
    RunArgsSchema.safeParse({ ...REQUIRED, days: undefined }).success,
    false,
  );
});

Deno.test("run arguments reject values of the wrong type", () => {
  const wrong: Array<[string, unknown]> = [
    ["registry", 1],
    ["package", 1],
    ["days", 1.5],
  ];
  for (const [name, value] of wrong) {
    assertEquals(
      RunArgsSchema.safeParse({ ...REQUIRED, [name]: value }).success,
      false,
      name,
    );
  }
});

Deno.test("run writes one result resource with the arguments it ran with", async () => {
  using runStub = stub(behaviour, "run", () => Promise.resolve([]));
  const args = RunArgsSchema.parse(REQUIRED);
  const writes: Array<{ specName: string; data: Record<string, unknown> }> = [];
  const out = await model.methods.run.execute(args, {
    globalArgs: SETTINGS,
    writeResource: (specName, name, data) => {
      writes.push({ specName, data });
      return Promise.resolve({ name });
    },
  });
  assertEquals(out.dataHandles.length, 1);
  assertSpyCallArgs(runStub, 0, [args, SETTINGS]);
  assertEquals(writes.length, 1);
  assertEquals(writes[0].specName, "result");
  assertEquals(writes[0].data.args, args);
  assertEquals(ResultSchema.safeParse(writes[0].data).success, true);
});

// The behaviour. Every test below calls `run` with a fake registry and a fixed
// clock, so no test reaches the network and none needs --allow-net.

import { assertMatch, assertRejects } from "jsr:@std/assert@1.0.19";
import { parse as parseYaml } from "jsr:@std/yaml@1.0.10";
import { type Item, ItemSchema, pick, run } from "./registry_version_pin.ts";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");

/** A fake registry: answers each URL from `pages`, 404 for any other, and records every URL asked. */
function fakeFetch(
  pages: Record<string, unknown>,
  status: Record<string, number> = {},
) {
  const asked: Array<{ url: string; init?: RequestInit }> = [];
  const fetch = (url: string, init?: RequestInit) => {
    asked.push({ url, init });
    if (status[url]) {
      return Promise.resolve(new Response("{}", { status: status[url] }));
    }
    if (!(url in pages)) {
      return Promise.resolve(
        new Response('{"error":"Not found"}', { status: 404 }),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify(pages[url]), { status: 200 }),
    );
  };
  return { fetch, asked };
}

const NPM_SDK = "https://registry.npmjs.org/@anthropic-ai%2fsdk";
const JSR_TESTING = "https://jsr.io/@swamp-club/swamp-testing/meta.json";

/** An npm document with older, deprecated, prerelease, young and unpublished versions. */
const npmSdk = {
  name: "@anthropic-ai/sdk",
  versions: {
    "0.68.0": {},
    "0.69.0": { deprecated: "broken build, use 0.70.0" },
    "0.70.0": {},
    "0.71.0-beta.1": {},
    "0.71.0": {},
  },
  time: {
    created: "2025-01-01T00:00:00.000Z",
    modified: "2026-12-10T11:00:00.000Z",
    "0.68.0": "2026-11-20T10:00:00.000Z",
    "0.69.0": "2026-11-25T10:00:00.000Z",
    "0.70.0": "2026-12-07T10:00:00.000Z",
    "0.71.0-beta.1": "2026-12-01T10:00:00.000Z",
    "0.71.0": "2026-12-09T10:00:00.000Z",
    // Unpublished: still in `time`, gone from `versions`. Never a candidate.
    "0.99.0": "2026-11-01T10:00:00.000Z",
  },
};

/** A JSR meta.json with a yanked version that would otherwise win. */
const jsrTesting = {
  scope: "swamp-club",
  name: "swamp-testing",
  latest: "0.3.0",
  versions: {
    "0.1.0": { createdAt: "2026-11-01T09:00:00.000Z" },
    "0.2.0": { createdAt: "2026-11-20T09:00:00.000Z", yanked: true },
    "0.3.0": { createdAt: "2026-12-09T09:00:00.000Z" },
    "0.4.0-rc.1": { createdAt: "2026-11-21T09:00:00.000Z" },
  },
};

async function one(
  args: { registry: string; package: string; days: number },
  pages: Record<string, unknown>,
  status: Record<string, number> = {},
): Promise<{ item: Item; asked: Array<{ url: string; init?: RequestInit }> }> {
  const { fetch, asked } = fakeFetch(pages, status);
  const items = await run(RunArgsSchema.parse(args), SETTINGS, {
    fetch,
    now: () => NOW,
  });
  assertEquals(items.length, 1, "exactly one item per run");
  assertEquals(ItemSchema.safeParse(items[0]).success, true);
  return { item: items[0], asked };
}

Deno.test("AC1: npm gives the newest non-deprecated, non-prerelease version at least 2 days old, with its date", async () => {
  const { item, asked } = await one(
    { registry: "npm", package: "anthropic-ai/sdk", days: 2 },
    { [NPM_SDK]: npmSdk },
  );
  assertEquals(asked.map((a) => a.url), [NPM_SDK]);
  assertEquals(item.found, true);
  assertEquals([item.version, item.publishedAt], [
    "0.70.0",
    "2026-12-07T10:00:00.000Z",
  ]);
  assertMatch(
    item.text,
    /^@anthropic-ai\/sdk on npm: 0\.70\.0, published 2026-12-07\./,
  );
});

Deno.test("AC1: the leading @ is optional, and the registry name is read case-blind", async () => {
  for (const p of ["@anthropic-ai/sdk", "anthropic-ai/sdk"]) {
    const { item, asked } = await one(
      { registry: "NPM", package: p, days: 2 },
      { [NPM_SDK]: npmSdk },
    );
    assertEquals(asked.map((a) => a.url), [NPM_SDK], p);
    assertEquals([item.registry, item.package, item.version], [
      "npm",
      "@anthropic-ai/sdk",
      "0.70.0",
    ], p);
  }
});

Deno.test("AC1: a plain npm name is read at its own URL", async () => {
  const { item, asked } = await one(
    { registry: "npm", package: "left-pad", days: 0 },
    {
      "https://registry.npmjs.org/left-pad": {
        versions: { "1.3.0": {} },
        time: { "1.3.0": "2018-04-01T00:00:00.000Z" },
      },
    },
  );
  assertEquals(asked.map((a) => a.url), [
    "https://registry.npmjs.org/left-pad",
  ]);
  assertEquals(item.text, "left-pad on npm: 1.3.0, published 2018-04-01.");
});

Deno.test("AC2: JSR never picks a yanked version, and swamp-club/swamp-testing gets its @", async () => {
  const { item, asked } = await one(
    { registry: "jsr", package: "swamp-club/swamp-testing", days: 7 },
    { [JSR_TESTING]: jsrTesting },
  );
  assertEquals(asked.map((a) => a.url), [JSR_TESTING]);
  assertEquals([item.package, item.version, item.publishedAt], [
    "@swamp-club/swamp-testing",
    "0.1.0",
    "2026-11-01T09:00:00.000Z",
  ]);
  assertEquals(
    item.text,
    "@swamp-club/swamp-testing on JSR: 0.1.0, published 2026-11-01. Newest is 0.3.0, published 2026-12-09, younger than 7 days.",
  );
});

Deno.test("AC3: a newest version younger than the cooldown is named with its date", async () => {
  const { item } = await one({
    registry: "npm",
    package: "anthropic-ai/sdk",
    days: 2,
  }, { [NPM_SDK]: npmSdk });
  assertEquals([item.newestVersion, item.newestPublishedAt], [
    "0.71.0",
    "2026-12-09T10:00:00.000Z",
  ]);
  assertEquals(
    item.text,
    "@anthropic-ai/sdk on npm: 0.70.0, published 2026-12-07. Newest is 0.71.0, published 2026-12-09, younger than 2 days.",
  );
});

Deno.test("AC3: when the newest version is old enough there is no Newest part", async () => {
  const { item } = await one({
    registry: "npm",
    package: "anthropic-ai/sdk",
    days: 1,
  }, { [NPM_SDK]: npmSdk });
  assertEquals([item.version, item.newestVersion, item.newestPublishedAt], [
    "0.71.0",
    null,
    null,
  ]);
  assertEquals(
    item.text,
    "@anthropic-ai/sdk on npm: 0.71.0, published 2026-12-09.",
  );
});

Deno.test("AC3: one day is said as a day", async () => {
  const doc = {
    versions: { "1.0.0": {}, "1.1.0": {} },
    time: {
      "1.0.0": "2026-11-01T00:00:00.000Z",
      "1.1.0": "2026-12-10T00:00:00.000Z",
    },
  };
  const { item } = await one({ registry: "npm", package: "a/b", days: 1 }, {
    "https://registry.npmjs.org/@a%2fb": doc,
  });
  assertEquals(
    item.text,
    "@a/b on npm: 1.0.0, published 2026-11-01. Newest is 1.1.0, published 2026-12-10, younger than 1 day.",
  );
});

Deno.test("a version published exactly at the cutoff is old enough", async () => {
  const doc = {
    versions: { "1.0.0": {} },
    time: { "1.0.0": "2026-12-08T12:00:00.000Z" },
  };
  const { item } = await one({ registry: "npm", package: "a/b", days: 2 }, {
    "https://registry.npmjs.org/@a%2fb": doc,
  });
  assertEquals(item.version, "1.0.0");
});

Deno.test("P1: order is by semver, so a later backport never counts as newer", async () => {
  const doc = {
    versions: { "4.1.0": {}, "3.9.5": {} },
    time: {
      "4.1.0": "2026-11-01T00:00:00.000Z",
      "3.9.5": "2026-11-15T00:00:00.000Z",
    },
  };
  const { item } = await one({ registry: "npm", package: "a/b", days: 2 }, {
    "https://registry.npmjs.org/@a%2fb": doc,
  });
  assertEquals([item.version, item.newestVersion], ["4.1.0", null]);
  const young = {
    ...doc,
    time: {
      "4.1.0": "2026-12-09T00:00:00.000Z",
      "3.9.5": "2026-12-09T06:00:00.000Z",
    },
  };
  const r = await one({ registry: "npm", package: "a/b", days: 0 }, {
    "https://registry.npmjs.org/@a%2fb": young,
  });
  assertEquals([r.item.version, r.item.newestVersion], ["4.1.0", null]);
});

Deno.test("P1: pick compares each part of the version as a number", () => {
  const at = "2026-01-01T00:00:00.000Z";
  const p = pick(
    [{ version: "1.9.0", publishedAt: at, withdrawn: false }, {
      version: "1.10.0",
      publishedAt: at,
      withdrawn: false,
    }],
    0,
    NOW,
  );
  assertEquals(p.chosen?.version, "1.10.0");
});

Deno.test("P2: npm's created, modified and unpublished entries in time are never candidates", async () => {
  const doc = {
    versions: { "1.0.0": {} },
    time: {
      created: "2020-01-01T00:00:00.000Z",
      modified: "2020-01-01T00:00:00.000Z",
      "1.0.0": "2026-12-09T00:00:00.000Z",
      "2.0.0": "2020-01-01T00:00:00.000Z",
    },
  };
  const { item } = await one({ registry: "npm", package: "a/b", days: 7 }, {
    "https://registry.npmjs.org/@a%2fb": doc,
  });
  assertEquals([item.version, item.text], [
    null,
    "No version is old enough yet.",
  ]);
});

Deno.test("AC4: no version old enough gives exactly the agreed line, still one item", async () => {
  const { item } = await one({
    registry: "npm",
    package: "anthropic-ai/sdk",
    days: 365,
  }, { [NPM_SDK]: npmSdk });
  assertEquals([item.found, item.version, item.publishedAt], [
    true,
    null,
    null,
  ]);
  assertEquals(item.text, "No version is old enough yet.");
  assertEquals(item.newestVersion, "0.71.0");
});

Deno.test("P5: a package with only deprecated, yanked or prerelease versions says so", async () => {
  const doc = {
    versions: { "1.0.0": { deprecated: "no" }, "2.0.0-beta.1": {} },
    time: {
      "1.0.0": "2026-01-01T00:00:00.000Z",
      "2.0.0-beta.1": "2026-01-02T00:00:00.000Z",
    },
  };
  const { item } = await one({ registry: "npm", package: "a/b", days: 2 }, {
    "https://registry.npmjs.org/@a%2fb": doc,
  });
  assertEquals([item.found, item.version, item.newestVersion], [
    true,
    null,
    null,
  ]);
  assertEquals(
    item.text,
    "@a/b on npm has no version that is not deprecated, yanked or a prerelease.",
  );
  const jsr = {
    versions: {
      "1.0.0": { createdAt: "2026-01-01T00:00:00.000Z", yanked: true },
    },
  };
  const r = await one({ registry: "jsr", package: "@a/b", days: 2 }, {
    "https://jsr.io/@a/b/meta.json": jsr,
  });
  assertEquals(
    r.item.text,
    "@a/b on JSR has no version that is not deprecated, yanked or a prerelease.",
  );
});

Deno.test("AC5: a package that does not exist is reported as not found, not thrown", async () => {
  const npm = await one(
    { registry: "npm", package: "nope/missing", days: 2 },
    {},
  );
  assertEquals([npm.item.found, npm.item.version, npm.item.text], [
    false,
    null,
    "@nope/missing was not found on npm.",
  ]);
  const jsr = await one(
    { registry: "jsr", package: "nope/missing", days: 2 },
    {},
  );
  assertEquals(jsr.asked.map((a) => a.url), [
    "https://jsr.io/@nope/missing/meta.json",
  ]);
  assertEquals([jsr.item.found, jsr.item.text], [
    false,
    "@nope/missing was not found on JSR.",
  ]);
});

Deno.test("AC5: JSR names are always scope/name, so a plain name is not found without asking", async () => {
  const { item, asked } = await one({
    registry: "jsr",
    package: "left-pad",
    days: 2,
  }, {});
  assertEquals(asked, []);
  assertEquals([item.found, item.text], [
    false,
    "left-pad was not found on JSR.",
  ]);
});

Deno.test("AC5: a name that is not a package name is not found without asking", async () => {
  for (const p of ["a/b/c", "../etc", "a b", "@/x", "a?b=1"]) {
    const { item, asked } = await one(
      { registry: "npm", package: p, days: 2 },
      {},
    );
    assertEquals(asked, [], p);
    assertEquals(item.found, false, p);
  }
});

Deno.test("R2-P2: an npm package whose every version was unpublished is not found", async () => {
  const doc = {
    name: "@a/b",
    time: {
      created: "2020-01-01T00:00:00.000Z",
      unpublished: { time: "2020-02-01T00:00:00.000Z", versions: ["1.0.0"] },
    },
  };
  const { item } = await one({ registry: "npm", package: "a/b", days: 2 }, {
    "https://registry.npmjs.org/@a%2fb": doc,
  });
  assertEquals([item.found, item.text], [false, "@a/b was not found on npm."]);
});

Deno.test("days 0 picks the newest usable version", async () => {
  const { item } = await one({
    registry: "npm",
    package: "anthropic-ai/sdk",
    days: 0,
  }, { [NPM_SDK]: npmSdk });
  assertEquals([item.version, item.newestVersion], ["0.71.0", null]);
});

Deno.test("negative days are refused by the arguments", () => {
  assertEquals(
    RunArgsSchema.safeParse({ ...REQUIRED, days: -1 }).success,
    false,
  );
});

Deno.test("an unknown registry is answered, not thrown, and nothing is asked", async () => {
  const { item, asked } = await one({
    registry: "pypi",
    package: "a/b",
    days: 2,
  }, {});
  assertEquals(asked, []);
  assertEquals([item.registry, item.found, item.text], [
    "pypi",
    false,
    "Only npm and JSR are read, not pypi.",
  ]);
});

Deno.test("a registry error fails the run with a one-line message", async () => {
  const { fetch } = fakeFetch({}, { [NPM_SDK]: 503 });
  await assertRejects(
    () =>
      run({ registry: "npm", package: "anthropic-ai/sdk", days: 2 }, SETTINGS, {
        fetch,
        now: () => NOW,
      }),
    Error,
    "npm answered HTTP 503 for @anthropic-ai/sdk.",
  );
  const down = () => Promise.reject(new TypeError("error sending request"));
  await assertRejects(
    () =>
      run({ registry: "jsr", package: "a/b", days: 2 }, SETTINGS, {
        fetch: down,
        now: () => NOW,
      }),
    Error,
    "Could not reach JSR: error sending request",
  );
});

Deno.test("each registry request gives up after 8 seconds", async () => {
  const { asked } = await one({
    registry: "npm",
    package: "anthropic-ai/sdk",
    days: 2,
  }, { [NPM_SDK]: npmSdk });
  assert(asked[0].init?.signal instanceof AbortSignal);
  const slow = () =>
    Promise.reject(new DOMException("Signal timed out.", "TimeoutError"));
  await assertRejects(
    () =>
      run({ registry: "npm", package: "a/b", days: 2 }, SETTINGS, {
        fetch: slow,
        now: () => NOW,
      }),
    Error,
    "npm did not answer within 8 seconds.",
  );
});

Deno.test("AC6: a real run writes only its one swamp result", async () => {
  const { fetch } = fakeFetch({ [NPM_SDK]: npmSdk });
  using _run = stub(
    behaviour,
    "run",
    (a, s) => run(a, s, { fetch, now: () => NOW }),
  );
  const writes: string[] = [];
  const args = RunArgsSchema.parse({
    registry: "npm",
    package: "anthropic-ai/sdk",
    days: 2,
  });
  let data: Record<string, unknown> = {};
  await model.methods.run.execute(args, {
    globalArgs: SETTINGS,
    writeResource: (specName, name, d) => {
      writes.push(`${specName}/${name}`);
      data = d;
      return Promise.resolve({ name });
    },
  });
  assertEquals(writes, ["result/result"]);
  const parsed = ResultSchema.parse(data);
  assertEquals((parsed.items[0] as Item).version, "0.70.0");
});

// The recipe: workflows/workflow-registry-version-pin-recipe.yaml.

async function recipe() {
  const wf = parseYaml(
    await Deno.readTextFile(
      new URL(
        "../../workflows/workflow-registry-version-pin-recipe.yaml",
        import.meta.url,
      ),
    ),
  ) as {
    id: string;
    name: string;
    tags: Record<string, string>;
    jobs: Array<
      {
        steps: Array<
          {
            task: {
              modelIdOrName: string;
              methodName: string;
              inputs: Record<string, string>;
            };
          }
        >;
      }
    >;
  };
  return { wf, tag: JSON.parse(wf.tags.puddlerouterRecipe) };
}

/** The router's shape for a repo piece. */
const REPO_SHAPE = /^[\w.-]+\/[\w.-]+$/;

Deno.test("recipe: both agreed phrases match, with the right pieces", async () => {
  const { tag } = await recipe();
  const re = new RegExp(tag.pattern, "i");
  const cases: Array<[string, string, string, string]> = [
    [
      "newest npm anthropic-ai/sdk older than 2 days",
      "npm",
      "anthropic-ai/sdk",
      "2",
    ],
    [
      "newest jsr swamp-club/swamp-testing older than 7 days",
      "jsr",
      "swamp-club/swamp-testing",
      "7",
    ],
  ];
  for (const [phrase, registry, pkg, days] of cases) {
    const m = phrase.match(re);
    assert(m, phrase);
    assertEquals(
      [
        m[tag.inputs.registry.capture],
        m[tag.inputs.package.capture],
        m[tag.inputs.days.capture],
      ],
      [registry, pkg, days],
    );
    assertMatch(m[tag.inputs.package.capture], REPO_SHAPE);
  }
  assertEquals([
    tag.inputs.registry.as,
    tag.inputs.package.as,
    tag.inputs.days.as,
  ], ["word", "repo", "int"]);
});

Deno.test("R2-P1: a phrase with @scope/name does not match, since the router's repo shape refuses the @", async () => {
  const { tag } = await recipe();
  const re = new RegExp(tag.pattern, "i");
  assertEquals(
    "newest npm @anthropic-ai/sdk older than 2 days".match(re),
    null,
  );
  assertEquals(
    "newest pypi requests/requests older than 2 days".match(re),
    null,
  );
});

Deno.test("AC4: the recipe answers no items with exactly the agreed line", async () => {
  const { tag } = await recipe();
  assertEquals(tag.empty, "No version is old enough yet.");
});

Deno.test("R2-P3: the recipe workflow has its own id, run limits, and the tag names the recipe and extension", async () => {
  const { wf, tag } = await recipe();
  const main = parseYaml(
    await Deno.readTextFile(
      new URL(
        "../../workflows/workflow-registry-version-pin.yaml",
        import.meta.url,
      ),
    ),
  ) as { id: string };
  assert(wf.id !== main.id);
  assertEquals(wf.name, "@puddleworks/registry-version-pin-recipe");
  assert(wf.tags.maxReruns && wf.tags.maxWallClock);
  assertEquals([tag.id, tag.extension, tag.dataName], [
    "registry-version-pin",
    "@puddleworks/registry-version-pin",
    "result",
  ]);
  assertEquals(tag.each, { path: "items", line: "{text}" });
  assertEquals(tag.template, "{lines}");
  assertEquals(tag.source, {
    url: "http://127.0.0.1:3002/requests/64af58d7-64aa-4474-bb57-df40113073aa",
    version: 1,
  });
  const steps = wf.jobs.flatMap((j) => j.steps);
  assertEquals(steps.length, 1);
  assertEquals([steps[0].task.modelIdOrName, steps[0].task.methodName], [
    "registry-version-pin-model",
    "run",
  ]);
  assertEquals(Object.keys(steps[0].task.inputs).sort(), [
    "days",
    "package",
    "registry",
  ]);
});

Deno.test("the model takes no settings, as the app spec says", () => {
  assertEquals(Object.keys(GlobalArgsSchema.shape), []);
  assertEquals(model.globalArguments, GlobalArgsSchema);
});

// Review round 1.

Deno.test("CR1: the README's test command has the permissions make test uses", async () => {
  const readme = await Deno.readTextFile(
    new URL("../../README.md", import.meta.url),
  );
  const make = await Deno.readTextFile(
    new URL("../../Makefile", import.meta.url),
  );
  const flags = (line: string) =>
    line.split(/\s+/).filter((w) => w.startsWith("--allow-")).sort();
  const makeLine = make.split("\n").find((l) => l.includes("$(DENO) test"))!;
  const readmeLines = readme.split("\n").filter((l) => /^\$DENO test /.test(l));
  assert(readmeLines.length > 0, "README has no $DENO test line");
  for (const l of readmeLines) assertEquals(flags(l), flags(makeLine), l);
});

Deno.test("CR2: npm names keep their case; JSR names are lower-cased", async () => {
  const npm = await one(
    { registry: "npm", package: "JSONStream", days: 0 },
    {
      "https://registry.npmjs.org/JSONStream": {
        versions: { "1.3.5": {} },
        time: { "1.3.5": "2018-11-01T00:00:00.000Z" },
      },
    },
  );
  assertEquals(npm.asked.map((a) => a.url), [
    "https://registry.npmjs.org/JSONStream",
  ]);
  assertEquals([npm.item.package, npm.item.version], ["JSONStream", "1.3.5"]);
  const jsr = await one(
    { registry: "jsr", package: "Swamp-Club/Swamp-Testing", days: 7 },
    { [JSR_TESTING]: jsrTesting },
  );
  assertEquals(jsr.asked.map((a) => a.url), [JSR_TESTING]);
  assertEquals(jsr.item.package, "@swamp-club/swamp-testing");
});

Deno.test("CR3: a body that is not JSON, or that times out while read, fails with the one-line message", async () => {
  const notJson = () =>
    Promise.resolve(new Response("<html>oops</html>", { status: 200 }));
  await assertRejects(
    () =>
      run({ registry: "npm", package: "a/b", days: 2 }, SETTINGS, {
        fetch: notJson,
        now: () => NOW,
      }),
    Error,
    "npm answered with something that is not JSON for @a/b.",
  );
  const stalls = () =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          pull(c) {
            c.error(new DOMException("Signal timed out.", "TimeoutError"));
          },
        }),
        { status: 200 },
      ),
    );
  await assertRejects(
    () =>
      run({ registry: "jsr", package: "a/b", days: 2 }, SETTINGS, {
        fetch: stalls,
        now: () => NOW,
      }),
    Error,
    "JSR did not answer within 8 seconds.",
  );
});

Deno.test("CR4: the run method logs when it starts and what it answered", async () => {
  using _run = stub(behaviour, "run", () =>
    Promise.resolve([{
      registry: "npm",
      package: "@a/b",
      found: true,
      version: "1.0.0",
      publishedAt: "2026-01-01T00:00:00.000Z",
      newestVersion: null,
      newestPublishedAt: null,
      text: "@a/b on npm: 1.0.0, published 2026-01-01.",
    }]));
  const logs: Array<{ message: string; props?: Record<string, unknown> }> = [];
  const args = RunArgsSchema.parse({
    registry: "npm",
    package: "a/b",
    days: 2,
  });
  await model.methods.run.execute(args, {
    globalArgs: SETTINGS,
    logger: {
      info: (message: string, props?: Record<string, unknown>) =>
        logs.push({ message, props }),
    },
    writeResource: (_s, name) => Promise.resolve({ name }),
  });
  assertEquals(logs.length, 2);
  assertEquals(logs[0].props, { registry: "npm", package: "a/b", days: 2 });
  assertMatch(logs[0].message, /\{package\}/);
  assertEquals(logs[1].props, {
    text: "@a/b on npm: 1.0.0, published 2026-01-01.",
  });
});
