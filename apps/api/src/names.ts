import contract from "../../../packages/shared/openapi.json" with { type: "json" };

import {
  acceptableName,
  forbidden,
} from "../../../packages/shared/src/names.js";
export { acceptableName };

const longestUserName =
  contract.components.schemas.UpdateMe.properties.name.maxLength;

/** A first name for someone new, which is always acceptable. */
export function nameFromEmail(email: string) {
  const usable = [...email.split("@")[0]]
    .filter((character) => !forbidden.test(character))
    .join("")
    .trim();
  return (
    acceptableName([...usable].slice(0, longestUserName).join("")) ??
    "Household user"
  );
}
