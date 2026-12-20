import { useFonts } from "expo-font";
import { createContext, type ReactNode, useContext } from "react";
import type { TextStyle } from "react-native";

import type { FontStyle } from "@/lib/app-settings";

type AppFontOption = {
  value: FontStyle;
  label: string;
  detail: string;
  family: string;
  source: number;
  sourceUri: string;
  license: "SIL Open Font License 1.1";
  licenseUrl: string;
};

export const NOTO_STATIC_FAMILIES = {
  500: "TravelFrame-NotoSansKR-Medium",
  600: "TravelFrame-NotoSansKR-SemiBold",
  700: "TravelFrame-NotoSansKR-Bold"
} as const;

const getNotoWeight = (requestedWeight: TextStyle["fontWeight"]): 500 | 600 | 700 => {
  const weight = requestedWeight === "bold" ? 700 : Number(requestedWeight);
  return weight >= 700 ? 700 : weight >= 600 ? 600 : 500;
};

export const APP_FONT_OPTIONS: AppFontOption[] = [
  {
    value: "noto_sans_kr",
    label: "Noto Sans KR",
    detail: "기본 UI에 잘 맞는 선명한 고딕체입니다.",
    family: NOTO_STATIC_FAMILIES[500],
    source: require("../assets/fonts/NotoSansKR-Medium.ttf"),
    sourceUri: "https://github.com/googlefonts/noto-cjk",
    license: "SIL Open Font License 1.1",
    licenseUrl: "https://github.com/google/fonts/blob/main/ofl/notosanskr/OFL.txt"
  },
  {
    value: "nanum_gothic",
    label: "Nanum Gothic",
    detail: "익숙하고 단정한 화면용 고딕체입니다.",
    family: "TravelFrame-NanumGothic",
    source: require("../assets/fonts/NanumGothic-Regular.ttf"),
    sourceUri: "https://raw.githubusercontent.com/google/fonts/main/ofl/nanumgothic/NanumGothic-Regular.ttf",
    license: "SIL Open Font License 1.1",
    licenseUrl: "https://github.com/google/fonts/blob/main/ofl/nanumgothic/OFL.txt"
  },
  {
    value: "gowun_dodum",
    label: "Gowun Dodum",
    detail: "부드럽고 편안한 인상의 돋움체입니다.",
    family: "TravelFrame-GowunDodum",
    source: require("../assets/fonts/GowunDodum-Regular.ttf"),
    sourceUri: "https://raw.githubusercontent.com/google/fonts/main/ofl/gowundodum/GowunDodum-Regular.ttf",
    license: "SIL Open Font License 1.1",
    licenseUrl: "https://github.com/google/fonts/blob/main/ofl/gowundodum/OFL.txt"
  },
  {
    value: "gugi",
    label: "Gugi",
    detail: "각진 인상이 강한 개성형 제목 폰트입니다.",
    family: "TravelFrame-Gugi",
    source: require("../assets/fonts/Gugi-Regular.ttf"),
    sourceUri: "https://raw.githubusercontent.com/google/fonts/main/ofl/gugi/Gugi-Regular.ttf",
    license: "SIL Open Font License 1.1",
    licenseUrl: "https://github.com/google/fonts/blob/main/ofl/gugi/OFL.txt"
  },
  {
    value: "black_han_sans",
    label: "Black Han Sans",
    detail: "굵고 강한 제목용 한글 디스플레이 폰트입니다.",
    family: "TravelFrame-BlackHanSans",
    source: require("../assets/fonts/BlackHanSans-Regular.ttf"),
    sourceUri: "https://raw.githubusercontent.com/google/fonts/main/ofl/blackhansans/BlackHanSans-Regular.ttf",
    license: "SIL Open Font License 1.1",
    licenseUrl: "https://github.com/google/fonts/blob/main/ofl/blackhansans/OFL.txt"
  }
];

export const APP_FONT_SOURCES = {
  ...APP_FONT_OPTIONS.reduce(
    (sources, option) => ({
      ...sources,
      [option.family]: option.source
    }),
    {} as Record<string, number>
  ),
  [NOTO_STATIC_FAMILIES[600]]: require("../assets/fonts/NotoSansKR-SemiBold.ttf"),
  [NOTO_STATIC_FAMILIES[700]]: require("../assets/fonts/NotoSansKR-Bold.ttf")
};

const FontLoadContext = createContext(false);

export function FontLoadProvider({ children }: { children: ReactNode }) {
  const [fontsLoaded, fontError] = useFonts(APP_FONT_SOURCES);

  return (
    <FontLoadContext.Provider value={fontsLoaded && !fontError}>
      {children}
    </FontLoadContext.Provider>
  );
}

export const useAppFontsReady = () => useContext(FontLoadContext);

export const getFontFamilyForStyle = (
  fontStyle: FontStyle,
  fontsReady: boolean,
  requestedWeight?: TextStyle["fontWeight"]
) => {
  if (!fontsReady) return undefined;
  if (fontStyle === "noto_sans_kr") return NOTO_STATIC_FAMILIES[getNotoWeight(requestedWeight)];
  return APP_FONT_OPTIONS.find((option) => option.value === fontStyle)?.family;
};

export const getResolvedFontStyle = (
  fontStyle: FontStyle,
  fontsReady: boolean,
  requestedWeight?: TextStyle["fontWeight"]
): Pick<TextStyle, "fontFamily" | "fontWeight"> => {
  const fontFamily = getFontFamilyForStyle(fontStyle, fontsReady, requestedWeight);
  if (!fontFamily) return requestedWeight === undefined ? {} : { fontWeight: requestedWeight };
  // Dynamic Expo fonts occupy the NORMAL slot. Each family is already the desired weight.
  return { fontFamily, fontWeight: "400" };
};

export const getFontOptionLabel = (fontStyle: FontStyle) =>
  APP_FONT_OPTIONS.find((option) => option.value === fontStyle)?.label ??
  APP_FONT_OPTIONS[0].label;
