import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "node_modules", "eslint.config.js"] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  { languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } } },
  reactHooks.configs.flat.recommended,
  // Classic browser scripts served as they are (theme.js): outside the TypeScript project, so the rules that need types are off.
  {
    files: ["public/*.js"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { sourceType: "script", globals: { document: "readonly", localStorage: "readonly", window: "readonly" }, parserOptions: { projectService: false, project: false } },
  },
);
