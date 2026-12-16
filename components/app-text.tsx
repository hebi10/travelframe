import {
  Text as NativeText,
  TextInput as NativeTextInput,
  StyleSheet,
  type StyleProp,
  type TextStyle,
  type TextInputProps,
  type TextProps
} from "react-native";

import { useAppAppearance } from "@/lib/app-appearance";
import { getResolvedFontStyle } from "@/lib/app-fonts";
import { typography } from "@/constants/app-theme";

const useSelectedFontStyle = (style: StyleProp<TextStyle>, applyFontSizeScale: boolean): TextStyle => {
  const { fontFamily, settings, fontSizeScale } = useAppAppearance();
  const resolvedStyle = StyleSheet.flatten(style);
  const fontScaleStyle: TextStyle =
    !applyFontSizeScale || fontSizeScale === 1
      ? {}
      : {
          fontSize: Math.round((resolvedStyle?.fontSize ?? typography.body) * fontSizeScale),
          ...(typeof resolvedStyle?.lineHeight === "number"
            ? { lineHeight: Math.round(resolvedStyle.lineHeight * fontSizeScale) }
            : {})
        };

  return {
    ...fontScaleStyle,
    ...getResolvedFontStyle(settings.fontStyle, Boolean(fontFamily), resolvedStyle?.fontWeight)
  };
};

export function AppText({ style, ...props }: TextProps) {
  const selectedFontStyle = useSelectedFontStyle(style, true);

  return <NativeText {...props} style={[style, selectedFontStyle]} />;
}

export function AppTextInput({ style, ...props }: TextInputProps) {
  const selectedFontStyle = useSelectedFontStyle(style, true);

  return <NativeTextInput {...props} style={[style, selectedFontStyle]} />;
}

export function AppFontText({ style, ...props }: TextProps) {
  const selectedFontStyle = useSelectedFontStyle(style, false);

  return <NativeText {...props} style={[style, selectedFontStyle]} />;
}
