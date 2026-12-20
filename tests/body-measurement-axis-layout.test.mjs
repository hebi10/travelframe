import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

function loadModule(path, imports = {}) {
  const source = readFileSync(path, "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    },
    reportDiagnostics: true
  });
  assert.deepEqual(js.diagnostics ?? [], []);
  const exports = {};
  vm.runInNewContext(js.outputText, {
    exports,
    require(name) {
      if (Object.hasOwn(imports, name)) return imports[name];
      throw new Error(`unexpected dependency: ${name}`);
    }
  }, { filename: path });
  return exports;
}

const seriesModule = loadModule("lib/body-measurement-series.ts");
const jsx = (type, props) => ({ type, props });
const fragment = Symbol("Fragment");
const appearance = {
  palette: {
    line: "#333333", surface: "#111111", text: "#ffffff",
    muted: "#aaaaaa", faint: "#999999", controlBorder: "#777777"
  },
  fontSizeScale: 1
};
const screen = { width: 360, fontScale: 1 };
let states = [];
let stateIndex = 0;
const hooks = {
  useMemo: fn => fn(),
  useState(initial) {
    const index = stateIndex++;
    if (!(index in states)) states[index] = initial;
    return [states[index], value => {
      states[index] = typeof value === "function" ? value(states[index]) : value;
    }];
  }
};
const flatten = style => Array.isArray(style)
  ? Object.assign({}, ...style.flat(Infinity).filter(Boolean))
  : style ?? {};
const chartModule = loadModule("components/body-measurement-summary-card.tsx", {
  "react": hooks,
  "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: fragment },
  "react-native": {
    Pressable: "Pressable",
    View: "View",
    StyleSheet: { create: values => values },
    useWindowDimensions: () => screen
  },
  "@expo/vector-icons": { Feather: "Feather" },
  "@/components/app-text": { AppText: "Text" },
  "@/constants/app-theme": {
    bodyFrameDesign: {
      borderWidth: 1, cardRadius: 8, buttonRadius: 8,
      minTouchSize: 44, primaryButtonHeight: 48
    },
    bodyFrameTypography: {
      caption: 12, body: 14, metric: 22, button: 14
    }
  },
  "@/lib/app-appearance": { useAppAppearance: () => appearance },
  "@/lib/body-measurement-series": seriesModule,
  "@/types/body-measurement": { bodyMeasurementMetricMeta: { weight: { label: "몸무게", unit: "kg" } } }
});

const points = [
  { id: "1", recordedAt: "2026-10-01T00:00:00Z", value: 71.5 },
  { id: "2", recordedAt: "2026-10-15T00:00:00Z", value: 71 },
  { id: "3", recordedAt: "2026-11-01T00:00:00Z", value: 70.5 }
];
function allNodes(value) {
  if (Array.isArray(value)) return value.flatMap(allNodes);
  if (!value || typeof value !== "object" || !("type" in value)) return [];
  return [value, ...allNodes(value.props?.children)];
}
function textOf(value) {
  if (Array.isArray(value)) return value.map(textOf).join("");
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}
function setup({ width, systemScale, appScale, chartOnly = false, input = points }) {
  screen.width = width;
  screen.fontScale = systemScale;
  appearance.fontSizeScale = appScale;
  states = [];
  stateIndex = 0;
  const card = chartModule.BodyMeasurementSummaryCard({
    metric: "weight", series: input, chartOnly
  });
  const spark = allNodes(card).find(node =>
    typeof node.type === "function" && node.type.name === "Sparkline"
  );
  assert.ok(spark, "both history and project detail use the shared chart");
  assert.equal(spark.props.series, input);
  const dates = allNodes(card).filter(node => node.type === "Text")
    .map(node => node.props.children)
    .filter(value => typeof value === "string" && /^(시작|최근) /.test(value));
  assert.equal(dates.length, 2);
  const render = () => {
    stateIndex = 0;
    const tree = spark.type(spark.props);
    const [axis, chart] = tree.props.children;
    return { tree, axis, chart, height: flatten(tree.props.style).minHeight };
  };
  return { render, dates };
}

test("chart reserves scaled space before measurements on small screens", () => {
  for (const width of [360, 412]) {
    for (const systemScale of [1, 1.3, 1.5]) {
      for (const appScale of [1, 1.22]) {
        const { render } = setup({ width, systemScale, appScale });
        const result = render();
        const minimumLabel = Math.ceil(Math.round(12 * appScale) * systemScale * 1.5);
        assert.ok(result.height >= 92);
        assert.ok(result.height >= minimumLabel * 3 + 8,
          `${width}dp at ${systemScale}x/${appScale}x needs room for three labels`);
      }
    }
  }
});

test("measured text heights keep labels above the dates and align the plot", () => {
  for (const width of [360, 412]) {
    for (const chartOnly of [false, true]) {
      const { render, dates } = setup({ width, systemScale: 1.3, appScale: 1.22, chartOnly });
      const before = render();
      const slots = before.axis.props.children;
      const labels = slots.map(node => node.props.children);
      assert.equal(flatten(before.axis.props.style).gap, 4);
      assert.deepEqual(Array.from(labels, node => node.props.children), ["71.5", "71", "70.5"]);
      const actualHeights = [34, 37, 41];
      for (const index of [2, 0, 1]) {
        labels[index].props.onLayout({
          nativeEvent: { layout: { height: actualHeights[index] } }
        });
        assert.ok(Number.isFinite(render().height), "out-of-order measurements stay finite");
      }
      const plotWidth = width - 108;
      const reserved = render();
      assert.ok(reserved.height >= actualHeights.reduce((sum, value) => sum + value, 0) + 8);
      const slotHeights = reserved.axis.props.children.map(node => flatten(node.props.style).minHeight);
      assert.deepEqual(Array.from(new Set(slotHeights)).length, 1);
      assert.ok(slotHeights[0] >= Math.max(...actualHeights));
      assert.equal(slotHeights[0] % 2, 0);
      assert.equal(flatten(reserved.axis.props.style).justifyContent, "space-between");
      for (const slot of reserved.axis.props.children) {
        assert.equal(flatten(slot.props.style).justifyContent, "center");
      }
      const actualChartHeight = reserved.height + 7;
      reserved.chart.props.onLayout({
        nativeEvent: { layout: { width: plotWidth, height: actualChartHeight } }
      });
      const after = render();
      assert.equal(flatten(after.chart.props.style).minHeight, after.height);
      assert.equal(flatten(after.chart.props.style).height, undefined);
      const [guide, lines, markers] = after.chart.props.children;
      assert.equal(flatten(guide.props.style).top, actualChartHeight / 2);
      assert.equal(lines.length, 2);
      assert.equal(markers.length, 3);
      const verticalPadding = slotHeights[0] / 2;
      const first = flatten(markers[0].props.style);
      const middle = flatten(markers[1].props.style);
      const last = flatten(markers[2].props.style);
      assert.equal(first.top + 3, verticalPadding);
      assert.equal(middle.top + 3, actualChartHeight / 2);
      assert.equal(last.top + 3, actualChartHeight - verticalPadding);
      const gap = flatten(after.axis.props.style).gap;
      const space = (actualChartHeight - slotHeights[0] * 3 - gap * 2) / 2 + gap;
      const slotCenters = [
        slotHeights[0] / 2,
        slotHeights[0] * 1.5 + space,
        slotHeights[0] * 2.5 + space * 2
      ];
      assert.deepEqual(
        [first.top + 3, middle.top + 3, last.top + 3],
        slotCenters,
        "maximum, midpoint and minimum labels align with the corresponding points"
      );
      assert.equal(first.left + 3, 6);
      assert.equal(last.left + 3, plotWidth - 6);
      assert.ok(dates[0].startsWith("시작 10."));
      assert.ok(dates[1].startsWith("최근 11."));
    }
  }
});

test("axis shrinks after a font-size reduction and handles equal readings", () => {
  const { render } = setup({ width: 360, systemScale: 1.5, appScale: 1.22 });
  const before = render();
  before.axis.props.children.forEach(slot =>
    slot.props.children.props.onLayout({ nativeEvent: { layout: { height: 50 } } })
  );
  const large = render();
  assert.ok(large.height >= 158);
  large.chart.props.onLayout({
    nativeEvent: { layout: { width: 252, height: large.height } }
  });
  assert.equal(flatten(render().chart.props.children[0].props.style).top, large.height / 2);
  screen.fontScale = 1;
  large.axis.props.children.forEach(slot =>
    slot.props.children.props.onLayout({ nativeEvent: { layout: { height: 18 } } })
  );
  const smaller = render();
  assert.equal(smaller.height, 92);
  smaller.chart.props.onLayout({
    nativeEvent: { layout: { width: 252, height: smaller.height } }
  });
  const smallReady = render();
  const [smallGuide, , smallMarkers] = smallReady.chart.props.children;
  const smallSlotHeight = flatten(smallReady.axis.props.children[0].props.style).minHeight;
  assert.equal(flatten(smallGuide.props.style).top, smallReady.height / 2);
  assert.equal(flatten(smallMarkers[0].props.style).top + 3, smallSlotHeight / 2);
  assert.equal(flatten(smallMarkers[2].props.style).top + 3, smallReady.height - smallSlotHeight / 2);

  const equal = points.map(point => ({ ...point, value: 71 }));
  const flatRender = setup({ width: 412, systemScale: 1.5, appScale: 1.22, input: equal }).render;
  const flatChart = flatRender();
  assert.equal(flatChart.axis.props.children.length, 1);
  assert.equal(flatChart.axis.props.children[0].props.children.props.children, "71");
  assert.equal(flatten(flatChart.axis.props.style).justifyContent, "center");
  assert.ok(flatChart.height >= 92);
  flatChart.chart.props.onLayout({
    nativeEvent: { layout: { width: 304, height: flatChart.height } }
  });
  const flatReady = flatRender();
  const markers = flatReady.chart.props.children[2];
  for (const marker of markers) {
    assert.equal(flatten(marker.props.style).top + 3, flatReady.height / 2);
  }
});

test("empty and single readings retain their guidance without drawing a chart", () => {
  for (const [input, guidance] of [
    [[], "아직 몸무게 기록이 없습니다."],
    [[points[0]], "기록이 하나 더 쌓이면 변화 선이 표시됩니다."]
  ]) {
    states = [];
    stateIndex = 0;
    const card = chartModule.BodyMeasurementSummaryCard({
      metric: "weight", series: input, chartOnly: true
    });
    const nodes = allNodes(card);
    assert.equal(nodes.some(node => typeof node.type === "function" && node.type.name === "Sparkline"), false);
    assert.ok(nodes.some(node => node.type === "Text" && textOf(node.props.children) === guidance));
  }
});

test("small fonts keep the minimum label slot aligned with the plot", () => {
  const { render } = setup({ width: 360, systemScale: 0.75, appScale: 0.92 });
  const before = render();
  const slotHeight = flatten(before.axis.props.children[0].props.style).minHeight;
  assert.ok(slotHeight >= 16);
  assert.equal(slotHeight % 2, 0);
  before.chart.props.onLayout({
    nativeEvent: { layout: { width: 252, height: before.height } }
  });
  const after = render();
  const markers = after.chart.props.children[2];
  assert.equal(flatten(markers[0].props.style).top + 3, slotHeight / 2);
  assert.equal(flatten(markers[2].props.style).top + 3, after.height - slotHeight / 2);
});
