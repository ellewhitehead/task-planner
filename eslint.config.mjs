import tseslint from "typescript-eslint";
export default tseslint.config(
  { ignores: ["**/dist/**", "packages/shared/src/api.ts"] },
  ...tseslint.configs.recommended,
);
