import { statSync } from "node:fs";
import { resolve, sep } from "node:path";

export const ORIGIN = "http://excalidraw.local";

export const CONTENT_TYPES = {
  ".html": "text/html",
  ".mjs": "text/javascript",
  ".woff2": "font/woff2",
};

export function parseDiagram(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`not valid JSON: ${error.message}`);
  }
  if (data?.type !== "excalidraw") {
    throw new Error('not an Excalidraw file: top-level "type" must be "excalidraw"');
  }
  if (!Array.isArray(data.elements) || data.elements.length === 0) {
    throw new Error('"elements" must be a non-empty array');
  }
  return data;
}

export function resolveAsset(urlPath, { pageFile, bundleFile, fontsDir }) {
  let path;
  try {
    path = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (path === "/page.html") return pageFile;
  if (path === "/excalidraw.mjs") return bundleFile;
  if (!path.startsWith("/fonts/")) return null;
  const root = resolve(fontsDir);
  const file = resolve(root, path.slice("/fonts/".length));
  return file.startsWith(root + sep) ? file : null;
}

export function locateAsset(urlPath, assets) {
  const file = resolveAsset(urlPath, assets);
  return file && statSync(file, { throwIfNoEntry: false })?.isFile() ? file : null;
}

const HEX_COLOR = /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;
const CJK = /[　-ヿ㐀-䶿一-鿿豈-﫿＀-￯]/;
const ASTRAL = /[\u{10000}-\u{10ffff}]/u;
const EXCALIFONT = 5;
const BOUND_TEXT_PADDING = 5;

// Every hex color written anywhere in the file, so a palette can be any document that lists its colors.
export function readPalette(text) {
  return new Set((text.match(HEX_COLOR) ?? []).map((color) => color.toLowerCase()));
}

// Problems that need no browser. Errors stop the render: a duplicate id, a reference to a missing element,
// a color outside the palette. Warnings do not: a binding written on one side only, a font that will not embed.
export function lintDiagram(data, palette) {
  const errors = [];
  const warnings = [];
  const elements = data.elements.filter((element) => element && !element.isDeleted);
  const byId = new Map();
  const seeds = new Map();

  for (const element of elements) {
    if (typeof element.id !== "string" || element.id === "") {
      errors.push(`a ${element.type ?? "typeless"} element has no id`);
      continue;
    }
    if (byId.has(element.id)) errors.push(`${element.id}: duplicate id`);
    byId.set(element.id, element);
    if (element.seed === undefined) continue;
    if (seeds.has(element.seed)) warnings.push(`${element.id}: seed ${element.seed} is also used by ${seeds.get(element.seed)}`);
    else seeds.set(element.seed, element.id);
  }

  const lists = (holder, id, type) => (holder.boundElements ?? []).some((bound) => bound.id === id && bound.type === type);

  for (const element of byId.values()) {
    const id = element.id;
    if (palette) {
      for (const key of ["strokeColor", "backgroundColor"]) {
        const color = element[key];
        if (color && color !== "transparent" && !palette.has(color.toLowerCase())) {
          errors.push(`${id}: ${key} ${color} is not in the palette`);
        }
      }
    }

    if (element.type === "text") {
      const text = element.text ?? "";
      if (element.containerId) {
        const container = byId.get(element.containerId);
        if (!container) errors.push(`${id}: containerId points at missing ${element.containerId}`);
        else if (!lists(container, id, "text")) warnings.push(`${id}: ${element.containerId} does not list it in boundElements`);
      }
      if (element.originalText !== undefined && element.originalText !== text) {
        warnings.push(`${id}: text and originalText differ; Excalidraw wraps from originalText`);
      }
      if (CJK.test(text) && element.fontFamily !== EXCALIFONT) {
        warnings.push(
          `${id}: CJK text in fontFamily ${element.fontFamily ?? 1}; only Excalifont (5) embeds a CJK font (Xiaolai), so elsewhere it falls back to the viewer's system font`,
        );
      }
      if (ASTRAL.test(text)) warnings.push(`${id}: emoji are not embedded, so they render differently for each viewer`);
    }

    for (const end of ["startBinding", "endBinding"]) {
      const target = element[end]?.elementId;
      if (!target) continue;
      if (!byId.has(target)) errors.push(`${id}: ${end} points at missing ${target}`);
      else if (!lists(byId.get(target), id, element.type)) warnings.push(`${id}: ${target} does not list it in boundElements, so it will not follow that shape`);
    }

    for (const bound of element.boundElements ?? []) {
      const other = byId.get(bound.id);
      if (!other) {
        errors.push(`${id}: boundElements lists missing ${bound.id}`);
        continue;
      }
      const pointsBack =
        bound.type === "text"
          ? other.containerId === id
          : other.startBinding?.elementId === id || other.endBinding?.elementId === id;
      if (!pointsBack) warnings.push(`${id}: boundElements lists ${bound.id}, which does not point back`);
    }

    if (element.type === "arrow" || element.type === "line") {
      if (!Array.isArray(element.points) || element.points.length < 2) {
        errors.push(`${id}: needs at least two points`);
        continue;
      }
      const span = (axis) => {
        const values = element.points.map((point) => point[axis]);
        return Math.max(...values) - Math.min(...values);
      };
      const [width, height] = [span(0), span(1)];
      if (Math.abs(width - Math.abs(element.width ?? width)) > 1 || Math.abs(height - Math.abs(element.height ?? height)) > 1) {
        warnings.push(`${id}: width and height ${element.width}x${element.height} do not match its points (${width}x${height})`);
      }
    }
  }
  return { errors, warnings };
}

// The room Excalidraw gives text inside a container (getBoundTextMaxWidth and getBoundTextMaxHeight).
export function boundTextRoom(container) {
  const inner = (size) => size - BOUND_TEXT_PADDING * 2;
  if (container.type === "ellipse") {
    return { width: inner(Math.round((container.width / 2) * Math.SQRT2)), height: inner(Math.round((container.height / 2) * Math.SQRT2)) };
  }
  if (container.type === "diamond") {
    return { width: inner(Math.round(container.width / 2)), height: inner(Math.round(container.height / 2)) };
  }
  return { width: inner(container.width), height: inner(container.height) };
}

// Compare text measured with the real fonts against the room it was given.
export function textFitWarnings(elements, measurements) {
  const byId = new Map(elements.map((element) => [element.id, element]));
  const warnings = [];
  for (const measured of measurements) {
    const text = byId.get(measured.id);
    if (measured.unloadedFont) {
      warnings.push(`${measured.id}: font ${measured.unloadedFont} did not load, so its fit was not measured`);
      continue;
    }
    const width = Math.ceil(measured.width);
    const height = Math.ceil(measured.height);
    const container = text.containerId ? byId.get(text.containerId) : null;
    if (container && container.type !== "arrow") {
      const room = boundTextRoom(container);
      if (width > room.width + 1) {
        warnings.push(`${text.id}: needs ${width}px across but ${container.id} leaves ${room.width}px; widen it or break the line`);
      }
      if (height > room.height + 1) {
        warnings.push(`${text.id}: needs ${height}px down but ${container.id} leaves ${room.height}px; make it taller`);
      }
    } else if (width > (text.width ?? 0) + 1) {
      warnings.push(`${text.id}: measures ${width}px but declares width ${text.width}; set width to at least ${width}, or the export can clip it`);
    }
  }
  return warnings;
}
