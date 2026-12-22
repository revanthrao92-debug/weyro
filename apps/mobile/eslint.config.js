// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ["dist/*"],
    plugins: {
      "unused-imports": require("eslint-plugin-unused-imports"),
    },
    rules: {
      "unused-imports/no-unused-imports": "warn",
      "unused-imports/no-unused-vars": "off",
      // react-native-svg's text parsers run css-select/domutils, whose CPU advisory is allow-listed in
      // scripts/audit-gate.mjs only because the app never parses SVG text (icons are components).
      "no-restricted-imports": ["error", {
        paths: [{
          name: "react-native-svg",
          importNames: ["SvgXml", "SvgCss", "SvgUri", "SvgCssUri", "SvgFromXml", "SvgFromUri", "LocalSvg", "WithLocalSvg", "parse"],
          message: "Don't parse SVG text in the app (see scripts/audit-gate.mjs, GHSA-42h4-gpjh-8xhf). Use an icon component.",
        }],
      }],
    },
  }
]);
