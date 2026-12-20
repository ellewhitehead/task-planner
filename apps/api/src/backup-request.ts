export type BackupRequest =
  { mode: "daily" } | { mode: "pre-deploy"; operationId: string };

export const operationIdPattern =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export function isOperationId(value: string) {
  return value.length === 36 && new RegExp(operationIdPattern).test(value);
}
