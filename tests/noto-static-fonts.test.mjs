import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = path => readFileSync(path, "utf8");

function loadModule(path, imports) {
  const compiled = ts.transpileModule(read(path), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    },
    reportDiagnostics: true
  });
  assert.deepEqual(compiled.diagnostics ?? [], []);
  const exports = {};
  vm.runInNewContext(compiled.outputText, {
    exports,
    require(name) {
      if (Object.hasOwn(imports, name)) return imports[name];
      if (name.startsWith("../assets/fonts/")) return name;
      throw new Error(`unexpected dependency: ${name}`);
    }
  }, { filename: path });
  return exports;
}

const jsx = (type, props) => ({ type, props });
const fonts = loadModule("lib/app-fonts.tsx", {
  "expo-font": { useFonts: () => [true, null] },
  "react": { createContext: value => ({ value }), useContext: context => context.value },
  "react/jsx-runtime": { jsx }
});

const flatten = style => Array.isArray(style)
  ? Object.assign({}, ...style.flat(Infinity).filter(Boolean))
  : style ?? {};

const appearance = {
  settings: { fontStyle: "noto_sans_kr" },
  fontFamily: "loaded",
  fontSizeScale: 1.3
};
const text = loadModule("components/app-text.tsx", {
  "react-native": {
    Text: "NativeText",
    TextInput: "NativeTextInput",
    StyleSheet: { flatten }
  },
  "react/jsx-runtime": { jsx },
  "@/lib/app-appearance": { useAppAppearance: () => appearance },
  "@/lib/app-fonts": fonts,
  "@/constants/app-theme": { typography: { body: 14 } }
});

test("Noto font assets contain static weight 500, 600 and 700 faces", () => {
  for (const [name, expectedWeight] of [
    ["NotoSansKR-Medium.ttf", 500],
    ["NotoSansKR-SemiBold.ttf", 600],
    ["NotoSansKR-Bold.ttf", 700]
  ]) {
    const font = readFileSync("assets/fonts/" + name);
    assert.ok(font.length >= 12);
    const tableCount = font.readUInt16BE(4);
    assert.ok(font.length >= 12 + tableCount * 16, name + " has a complete table directory");
    const tables = new Map();
    for (let i = 0; i < tableCount; i += 1) {
      const index = 12 + i * 16;
      const tag = font.toString("ascii", index, index + 4);
      const offset = font.readUInt32BE(index + 8);
      const length = font.readUInt32BE(index + 12);
      assert.ok(offset + length <= font.length, name + " has complete " + tag);
      tables.set(tag, { offset, length });
    }
    assert.ok(tables.has("OS/2"), name + " exposes its real weight");
    assert.ok(tables.get("OS/2").length >= 6, name + " has a valid OS/2 table");
    assert.equal(font.readUInt16BE(tables.get("OS/2").offset + 4), expectedWeight);
    assert.equal(tables.has("fvar"), false, name + " must be a static face");
  }
});

test("static Noto faces retain the original Unicode character coverage", () => {
  const unicodePoints = font => {
    const tableCount = font.readUInt16BE(4);
    let cmap;
    for (let i = 0; i < tableCount; i += 1) {
      const index = 12 + i * 16;
      if (font.toString("ascii", index, index + 4) === "cmap") {
        cmap = font.readUInt32BE(index + 8);
      }
    }
    assert.ok(Number.isInteger(cmap), "font needs a Unicode cmap");
    let subtable;
    for (let i = 0; i < font.readUInt16BE(cmap + 2); i += 1) {
      const entry = cmap + 4 + i * 8;
      const offset = cmap + font.readUInt32BE(entry + 4);
      if (font.readUInt16BE(offset) === 12) {
        subtable = offset;
        break;
      }
    }
    assert.ok(Number.isInteger(subtable), "font needs a full Unicode cmap");
    const points = new Set();
    const groups = font.readUInt32BE(subtable + 12);
    for (let i = 0; i < groups; i += 1) {
      const entry = subtable + 16 + i * 12;
      const first = font.readUInt32BE(entry);
      const last = font.readUInt32BE(entry + 4);
      assert.ok(last <= 0x10ffff && first <= last);
      for (let point = first; point <= last; point += 1) points.add(point);
    }
    return points;
  };

  const original = unicodePoints(readFileSync("assets/fonts/NotoSansKR.ttf"));
  for (const name of ["Medium", "SemiBold", "Bold"]) {
    const face = unicodePoints(readFileSync("assets/fonts/NotoSansKR-" + name + ".ttf"));
    assert.equal([...original].filter(point => !face.has(point)).length, 0,
      name + " must retain every original Unicode character");
  }
});

test("weight mapping selects each bundled Noto family and keeps other families", () => {
  const family = (weight, ready = true) =>
    fonts.getFontFamilyForStyle("noto_sans_kr", ready, weight);
  const medium = "TravelFrame-NotoSansKR-Medium";
  const semibold = "TravelFrame-NotoSansKR-SemiBold";
  const bold = "TravelFrame-NotoSansKR-Bold";
  for (const weight of [undefined, "normal", "400", "500", 500]) {
    assert.equal(family(weight), medium);
  }
  for (const weight of ["600", 600]) assert.equal(family(weight), semibold);
  for (const weight of ["700", "800", "900", 700, 900, "bold"]) {
    assert.equal(family(weight), bold);
  }
  assert.equal(fonts.APP_FONT_SOURCES[medium], "../assets/fonts/NotoSansKR-Medium.ttf");
  assert.equal(fonts.APP_FONT_SOURCES[semibold], "../assets/fonts/NotoSansKR-SemiBold.ttf");
  assert.equal(fonts.APP_FONT_SOURCES[bold], "../assets/fonts/NotoSansKR-Bold.ttf");
  assert.equal(family("700", false), undefined);
  for (const [style, expected] of [
    ["nanum_gothic", "TravelFrame-NanumGothic"],
    ["gowun_dodum", "TravelFrame-GowunDodum"],
    ["gugi", "TravelFrame-Gugi"],
    ["black_han_sans", "TravelFrame-BlackHanSans"]
  ]) {
    assert.equal(fonts.getFontFamilyForStyle(style, true, "bold"), expected);
    assert.equal(fonts.getFontFamilyForStyle(style, false, "bold"), undefined);
    const resolved = fonts.getResolvedFontStyle(style, true, "bold");
    assert.equal(resolved.fontFamily, expected);
    assert.equal(resolved.fontWeight, "400");
  }
});

test("native font resolution retains requested weight when fonts are not ready", () => {
  const ready = fonts.getResolvedFontStyle("noto_sans_kr", true, "700");
  assert.equal(ready.fontFamily, "TravelFrame-NotoSansKR-Bold");
  assert.equal(ready.fontWeight, "400");
  const fallback = fonts.getResolvedFontStyle("noto_sans_kr", false, "700");
  assert.equal(fallback.fontFamily, undefined);
  assert.equal(fallback.fontWeight, "700");
  assert.deepEqual({ ...fonts.getResolvedFontStyle("noto_sans_kr", false) }, {});
});

test("shared text and input apply the correct face, size scaling and system fallback", () => {
  const style = { fontWeight: "600", fontSize: 20, lineHeight: 24 };
  for (const [name, nativeType, scaled] of [
    ["AppText", "NativeText", true],
    ["AppTextInput", "NativeTextInput", true],
    ["AppFontText", "NativeText", false]
  ]) {
    const rendered = text[name]({ style, value: "example", allowFontScaling: true });
    const result = flatten(rendered.props.style);
    assert.equal(rendered.type, nativeType);
    assert.equal(rendered.props.allowFontScaling, true);
    assert.equal(result.fontFamily, "TravelFrame-NotoSansKR-SemiBold");
    assert.equal(result.fontWeight, "400");
    assert.equal(result.fontSize, scaled ? 26 : 20);
    assert.equal(result.lineHeight, scaled ? 31 : 24);
  }
  appearance.fontFamily = undefined;
  const fallback = flatten(text.AppText({ style }).props.style);
  assert.equal(fallback.fontFamily, undefined);
  assert.equal(fallback.fontWeight, "600");
  appearance.fontFamily = "loaded";
  appearance.settings.fontStyle = "nanum_gothic";
  const alternate = flatten(text.AppTextInput({ style }).props.style);
  assert.equal(alternate.fontFamily, "TravelFrame-NanumGothic");
  assert.equal(alternate.fontWeight, "400");
});
