import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const rendererDir = resolve(fileURLToPath(import.meta.url), "../../../../home/dot_claude/skills/excalidraw-diagram/renderer");
const { boundTextRoom, lintDiagram, locateAsset, parseDiagram, readPalette, resolveAsset, textFitWarnings } = await import(
  join(rendererDir, "lib.mjs")
);

const workdir = mkdtempSync(join(tmpdir(), "excalidraw-guards-"));
after(() => rmSync(workdir, { recursive: true, force: true }));

describe("parseDiagram", () => {
  const element = { id: "a", type: "rectangle", x: 0, y: 0 };

  test("accepts a minimal diagram", () => {
    const data = parseDiagram(JSON.stringify({ type: "excalidraw", elements: [element] }));
    assert.equal(data.elements.length, 1);
  });

  test("rejects text that is not JSON", () => {
    assert.throws(() => parseDiagram("{not json"), /not valid JSON/);
  });

  test("rejects JSON without type excalidraw", () => {
    assert.throws(() => parseDiagram(JSON.stringify({ type: "other", elements: [element] })), /not an Excalidraw file/);
    assert.throws(() => parseDiagram("null"), /not an Excalidraw file/);
  });

  test("rejects missing or empty elements", () => {
    assert.throws(() => parseDiagram(JSON.stringify({ type: "excalidraw" })), /non-empty array/);
    assert.throws(() => parseDiagram(JSON.stringify({ type: "excalidraw", elements: [] })), /non-empty array/);
  });
});

describe("resolveAsset", () => {
  const assets = { pageFile: "/r/page.html", bundleFile: "/r/dist/excalidraw.mjs", fontsDir: "/r/dist/fonts" };

  test("serves the page, the bundle and files under fonts", () => {
    assert.equal(resolveAsset("/page.html", assets), "/r/page.html");
    assert.equal(resolveAsset("/excalidraw.mjs", assets), "/r/dist/excalidraw.mjs");
    assert.equal(resolveAsset("/fonts/Excalifont/a.woff2", assets), "/r/dist/fonts/Excalifont/a.woff2");
  });

  test("refuses anything else", () => {
    assert.equal(resolveAsset("/", assets), null);
    assert.equal(resolveAsset("/favicon.ico", assets), null);
    assert.equal(resolveAsset("/fonts", assets), null);
    assert.equal(resolveAsset("/fonts/", assets), null);
  });

  test("refuses path traversal out of fonts", () => {
    assert.equal(resolveAsset("/fonts/../../etc/passwd", assets), null);
    assert.equal(resolveAsset("/fonts/%2e%2e/%2e%2e/etc/passwd", assets), null);
    assert.equal(resolveAsset("/fonts/../fonts-evil/a.woff2", assets), null);
    assert.equal(resolveAsset("/fonts/%zz", assets), null);
  });
});

describe("locateAsset", () => {
  const fontsDir = join(workdir, "fonts");
  mkdirSync(join(fontsDir, "Family"), { recursive: true });
  writeFileSync(join(fontsDir, "Family", "a.woff2"), "font");
  const assets = { pageFile: join(workdir, "page.html"), bundleFile: join(workdir, "bundle.mjs"), fontsDir };
  writeFileSync(assets.pageFile, "<html>");

  test("returns regular files that exist", () => {
    assert.equal(locateAsset("/fonts/Family/a.woff2", assets), join(fontsDir, "Family", "a.woff2"));
    assert.equal(locateAsset("/page.html", assets), assets.pageFile);
  });

  test("refuses directories", () => {
    assert.equal(locateAsset("/fonts/Family", assets), null);
    assert.equal(locateAsset("/fonts/Family/", assets), null);
  });

  test("refuses files that do not exist", () => {
    assert.equal(locateAsset("/fonts/Family/missing.woff2", assets), null);
    assert.equal(locateAsset("/excalidraw.mjs", assets), null);
  });

  test("refuses traversal", () => {
    assert.equal(locateAsset("/fonts/../page.html", assets), null);
  });
});

describe("render.mjs input validation", () => {
  const run = (...args) => spawnSync("node", [join(rendererDir, "render.mjs"), ...args], { encoding: "utf8" });
  const write = (name, content) => {
    const file = join(workdir, name);
    writeFileSync(file, content);
    return file;
  };

  test("fails on a missing input file before touching a browser", () => {
    const result = run(join(workdir, "missing.excalidraw"));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /input not found/);
  });

  test("fails on invalid JSON", () => {
    const result = run(write("bad.excalidraw", "{nope"));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not valid JSON/);
  });

  test("fails on a non-Excalidraw document", () => {
    const result = run(write("other.excalidraw", '{"type":"other","elements":[{}]}'));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not an Excalidraw file/);
  });

  test("fails on empty elements", () => {
    const result = run(write("empty.excalidraw", '{"type":"excalidraw","elements":[]}'));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /non-empty array/);
  });

  test("reports an unknown option with usage instead of a stack trace", () => {
    const result = run("--bogus", write("ok.excalidraw", "{}"));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /usage/);
    assert.doesNotMatch(result.stderr, /node:internal/);
  });

  test("fails without an input argument", () => {
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /usage/);
  });
});

describe("readPalette", () => {
  test("collects every hex color in the document, lowercased", () => {
    const palette = readPalette("| Ink | `#0A0A0A` |\n| Accent | `#0e7490` | fill `#cffafe` |\nshort #abc, not #12345");
    assert.deepEqual([...palette].sort(), ["#0a0a0a", "#0e7490", "#abc", "#cffafe"]);
  });

  test("finds nothing in a document without colors", () => {
    assert.equal(readPalette("no colors here").size, 0);
  });
});

describe("lintDiagram", () => {
  const palette = new Set(["#111827", "#1f2933"]);
  const box = (extra = {}) => ({ id: "box", type: "rectangle", strokeColor: "#1f2933", seed: 1, ...extra });
  const label = (extra = {}) => ({
    id: "label",
    type: "text",
    text: "Ingest",
    originalText: "Ingest",
    fontFamily: 5,
    strokeColor: "#111827",
    containerId: "box",
    seed: 2,
    ...extra,
  });
  const arrow = (extra = {}) => ({
    id: "arrow",
    type: "arrow",
    width: 100,
    height: 0,
    points: [
      [0, 0],
      [100, 0],
    ],
    strokeColor: "#1f2933",
    endBinding: { elementId: "box", focus: 0, gap: 2 },
    seed: 3,
    ...extra,
  });
  const lint = (elements, withPalette = palette) => lintDiagram({ elements }, withPalette);

  test("passes a consistent diagram", () => {
    const result = lint([
      box({
        boundElements: [
          { id: "label", type: "text" },
          { id: "arrow", type: "arrow" },
        ],
      }),
      label(),
      arrow(),
    ]);
    assert.deepEqual(result, { errors: [], warnings: [] });
  });

  test("errors on a duplicate id", () => {
    assert.match(lint([box(), box({ seed: 9 })]).errors.join(), /box: duplicate id/);
  });

  test("errors on references to missing elements", () => {
    const { errors } = lint([label({ containerId: "gone" }), arrow({ endBinding: { elementId: "gone" } }), box({ boundElements: [{ id: "ghost", type: "arrow" }] })]);
    assert.equal(errors.length, 3);
    assert.match(errors.join("\n"), /containerId points at missing gone/);
    assert.match(errors.join("\n"), /endBinding points at missing gone/);
    assert.match(errors.join("\n"), /boundElements lists missing ghost/);
  });

  test("errors on a color outside the palette, and skips the check without one", () => {
    assert.match(lint([box({ backgroundColor: "#ff0000" })]).errors.join(), /backgroundColor #ff0000 is not in the palette/);
    assert.deepEqual(lint([box({ backgroundColor: "transparent" })]).errors, []);
    assert.deepEqual(lint([box({ strokeColor: "#ff0000" })], null).errors, []);
  });

  test("warns on a binding written on one side only", () => {
    const { errors, warnings } = lint([box(), label(), arrow()]);
    assert.deepEqual(errors, []);
    assert.match(warnings.join("\n"), /label: box does not list it/);
    assert.match(warnings.join("\n"), /arrow: box does not list it in boundElements, so it will not follow that shape/);
  });

  test("warns on CJK outside Excalifont and on emoji", () => {
    const { warnings } = lint([{ id: "t", type: "text", text: "日本語", fontFamily: 3 }, { id: "e", type: "text", text: "ok 👍", fontFamily: 5 }]);
    assert.match(warnings.join("\n"), /t: CJK text in fontFamily 3/);
    assert.match(warnings.join("\n"), /e: emoji are not embedded/);
    assert.deepEqual(lint([{ id: "t", type: "text", text: "日本語", fontFamily: 5 }]).warnings, []);
  });

  test("warns on a duplicate seed, a stale originalText, and a size that disagrees with the points", () => {
    const { warnings } = lint([box(), label({ seed: 1, originalText: "old", containerId: undefined }), arrow({ width: 50, endBinding: undefined })]);
    assert.match(warnings.join("\n"), /label: seed 1 is also used by box/);
    assert.match(warnings.join("\n"), /label: text and originalText differ/);
    assert.match(warnings.join("\n"), /arrow: width and height 50x0 do not match its points \(100x0\)/);
  });

  test("ignores deleted elements", () => {
    assert.deepEqual(lint([box(), box({ isDeleted: true })]).errors, []);
  });
});

describe("boundTextRoom", () => {
  test("matches Excalidraw's room for each container shape", () => {
    assert.deepEqual(boundTextRoom({ type: "rectangle", width: 200, height: 80 }), { width: 190, height: 70 });
    assert.deepEqual(boundTextRoom({ type: "ellipse", width: 200, height: 100 }), { width: 131, height: 61 });
    assert.deepEqual(boundTextRoom({ type: "diamond", width: 200, height: 100 }), { width: 90, height: 40 });
  });
});

describe("textFitWarnings", () => {
  const elements = [
    { id: "box", type: "rectangle", width: 160, height: 60 },
    { id: "inside", type: "text", width: 150, containerId: "box" },
    { id: "free", type: "text", width: 100 },
    { id: "path", type: "arrow", width: 100, height: 0 },
    { id: "on_arrow", type: "text", width: 80, containerId: "path" },
  ];

  test("passes text that fits", () => {
    assert.deepEqual(textFitWarnings(elements, [{ id: "inside", width: 150.4, height: 25 }, { id: "free", width: 100.9, height: 25 }]), []);
  });

  test("names text wider or taller than its container", () => {
    const warnings = textFitWarnings(elements, [{ id: "inside", width: 260, height: 75 }]);
    assert.match(warnings.join("\n"), /inside: needs 260px across but box leaves 150px/);
    assert.match(warnings.join("\n"), /inside: needs 75px down but box leaves 50px/);
  });

  test("compares free text and arrow labels with their declared width", () => {
    const warnings = textFitWarnings(elements, [{ id: "free", width: 231.2, height: 25 }, { id: "on_arrow", width: 120, height: 25 }]);
    assert.match(warnings.join("\n"), /free: measures 232px but declares width 100; set width to at least 232/);
    assert.match(warnings.join("\n"), /on_arrow: measures 120px but declares width 80/);
  });

  test("reports a font that did not load instead of guessing", () => {
    assert.match(textFitWarnings(elements, [{ id: "free", unloadedFont: '20px "Nunito"' }]).join(), /font 20px "Nunito" did not load/);
  });
});

describe("render.mjs checks before the browser", () => {
  const run = (...args) => spawnSync("node", [join(rendererDir, "render.mjs"), ...args], { encoding: "utf8" });
  const diagram = (strokeColor) =>
    JSON.stringify({ type: "excalidraw", elements: [{ id: "box", type: "rectangle", strokeColor }] });
  const write = (name, content) => {
    const file = join(workdir, name);
    writeFileSync(file, content);
    return file;
  };

  test("--check passes a diagram on the default palette without rendering", () => {
    const result = run(write("on-palette.excalidraw", diagram("#1d4ed8")), "--check");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /on-palette\.excalidraw: ok/);
  });

  test("stops on a color outside the palette and writes nothing", () => {
    const output = join(workdir, "off-palette.png");
    const result = run(write("off-palette.excalidraw", diagram("#ff0000")), "--output", output);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /strokeColor #ff0000 is not in the palette/);
    assert.match(result.stderr, /nothing written/);
  });

  test("--palette takes the colors from any document, and none turns the check off", () => {
    const palette = write("house.md", "| Ink | `#ff0000` |");
    assert.equal(run(write("house.excalidraw", diagram("#ff0000")), "--check", "--palette", palette).status, 0);
    assert.equal(run(write("anything.excalidraw", diagram("#123456")), "--check", "--palette", "none").status, 0);
  });

  test("fails on a palette file that is missing or lists no colors", () => {
    const input = write("p.excalidraw", diagram("#1d4ed8"));
    assert.match(run(input, "--check", "--palette", join(workdir, "missing.md")).stderr, /palette not found/);
    assert.match(run(input, "--check", "--palette", write("empty.md", "no colors")).stderr, /lists no hex colors/);
  });

  test("refuses --scale together with --png-width", () => {
    const result = run(write("both.excalidraw", diagram("#1d4ed8")), "--scale", "2", "--png-width", "800");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--scale and --png-width are alternatives/);
  });

  test("rejects a --png-width that is not a positive number", () => {
    assert.match(run(write("w.excalidraw", diagram("#1d4ed8")), "--png-width", "wide").stderr, /must be positive numbers/);
  });
});
