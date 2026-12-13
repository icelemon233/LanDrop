export type InputManifest = { files: Record<string, string>; digest: string };
export function inputManifest(
  root: string,
  inputs: readonly string[],
  excluded?: readonly string[],
): Promise<InputManifest>;
export function productInputs(root: string, area: string): Promise<InputManifest>;
