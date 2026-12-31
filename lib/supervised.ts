import type { Create } from "./protocol.ts";
export const perfumeTest = {
  model: "fal-ai/flux/schnell",
  ratio: "1:1",
  prompt:
    "Create a premium commercial product photograph of a matte black perfume bottle on a dark reflective surface, with soft golden lighting, cinematic shadows and an elegant luxury advertising composition. No text.",
} as const;
export function matchesTest(cmd: Create) {
  return (
    cmd.model === perfumeTest.model &&
    cmd.ratio === perfumeTest.ratio &&
    cmd.prompt === perfumeTest.prompt &&
    !cmd.image &&
    !cmd.artifact &&
    !cmd.conversation
  );
}
export const testSize = {
  value: { width: 512, height: 512 },
  label: "Image size",
  sourceEndpointId: perfumeTest.model,
};
export const testEstimate =
  "1 image · 512 × 512 · $0.003 estimated image charge. Agent usage may cost extra.";

export const costWarning =
  "fal does not expose complete approval-group membership or final image parameters. One approval could release additional generations and incur extra charges.";
