export const colors = {
  background: "#F7F7F8",
  chrome: "#F7F7F8",
  surface: "#FFFFFF",
  surfaceElevated: "#FFFFFF",
  controlBorder: "#7A7A86",
  surfaceStrong: "#ECEEF1",
  text: "#111114",
  muted: "#52525B",
  faint: "#5D6269",
  line: "#E4E4E8",
  darkLine: "#3D454E",
  inverse: "#FFFFFF",
  ink: "#111114"
} as const;

export const spacing = {
  screen: 22,
  section: 28,
  row: 14,
  tight: 8
} as const;

export const typography = {
  eyebrow: 11,
  body: 14,
  small: 12,
  title: 30,
  section: 16,
  button: 12
} as const;

export const controls = {
  height: 44,
  compactHeight: 36,
  borderWidth: 1
} as const;


export const bodyFrameAccent = "#C6FF4D" as const;

export const bodyFrameStatusColors = {
  success: "#147344",
  warning: "#965600",
  error: "#B42335"
} as const;

export const bodyFrameDarkStatusColors = {
  success: "#7AD6A1",
  warning: "#F4C16C",
  error: "#FF9199"
} as const;

export const getBodyFrameStatusColors = (palette: { background: string }) =>
  palette.background === colors.background
    ? bodyFrameStatusColors
    : bodyFrameDarkStatusColors;

export const journalAccent = "#C1F756";

export const bodyFrameDarkColors = {
  background: "#0E0E10",
  chrome: "#0E0E10",
  surface: "#1A1A1E",
  surfaceElevated: "#232329",
  controlBorder: "#7A7A86",
  surfaceStrong: "#292D31",
  text: "#F5F5F7",
  muted: "#B0B0BA",
  faint: "#9494A0",
  line: "#2C2C34",
  darkLine: "#D5D9DE",
  inverse: "#111114",
  ink: "#F5F5F7"
} as const;

export const getNavigationPalette = (
  pathname: string,
  appPalette: Record<keyof typeof colors, string>
) => pathname === "/camera" ? bodyFrameDarkColors : appPalette;

export const getBodyFrameControlColors = (palette: {
  text: string;
  inverse: string;
  surface: string;
  controlBorder: string;
  faint: string;
}) => ({
  primaryBackground: palette.text,
  primaryText: palette.inverse,
  secondaryBackground: palette.surface,
  secondaryText: palette.text,
  secondaryBorder: palette.controlBorder,
  selected: palette.text,
  unselected: palette.faint
});

export const bodyFrameDesign = {
  horizontalPadding: 16,
  contentMaxWidth: 750,
  listMaxWidth: 640,
  gridMaxWidth: 680,
  sectionGap: 28,
  controlGap: 10,
  minTouchSize: 44,
  iconSize: 20,
  primaryButtonHeight: 48,
  cardRadius: 8,
  buttonRadius: 8,
  modalRadius: 10,
  bottomSheetRadius: 12,
  borderWidth: 1
} as const;

export const bodyFrameSheetDesign = {
  backdropColor: "rgba(0,0,0,0.62)",
  maxHeight: "86%",
  handleWidth: 36,
  handleHeight: 4,
  handleRadius: 2,
  footerGap: 10
} as const;

export const bodyFrameTypography = {
  pageTitle: 26,
  projectTitle: 24,
  sectionTitle: 18,
  metric: 22,
  rowTitle: 14,
  body: 14,
  caption: 12,
  button: 14
} as const;
