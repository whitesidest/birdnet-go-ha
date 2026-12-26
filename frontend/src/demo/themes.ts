/** Home Assistant's default light and dark theme variables, for the demo page. */
export const THEMES: Record<"light" | "dark", Record<string, string>> = {
  light: {
    "--primary-color": "#03a9f4",
    "--rgb-primary-color": "3, 169, 244",
    "--primary-text-color": "#212121",
    "--rgb-primary-text-color": "33, 33, 33",
    "--secondary-text-color": "#727272",
    "--primary-background-color": "#fafafa",
    "--card-background-color": "#ffffff",
    "--divider-color": "rgba(0, 0, 0, 0.12)",
    "--success-color": "#43a047",
    "--warning-color": "#ffa600",
    "--error-color": "#db4437",
  },
  dark: {
    "--primary-color": "#03a9f4",
    "--rgb-primary-color": "3, 169, 244",
    "--primary-text-color": "#e1e1e1",
    "--rgb-primary-text-color": "225, 225, 225",
    "--secondary-text-color": "#9b9b9b",
    "--primary-background-color": "#111111",
    "--card-background-color": "#1c1c1c",
    "--divider-color": "rgba(225, 225, 225, 0.12)",
    "--success-color": "#43a047",
    "--warning-color": "#ffa600",
    "--error-color": "#db4437",
  },
};
