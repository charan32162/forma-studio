// Exact provider IDs only. There is no automatic model or fallback in V1.
export const textModels = [
  "fal-ai/flux/schnell",
  "fal-ai/flux/dev",
  "google/nano-banana-2.1",
  "openai/gpt-image-2",
] as const;
export const editModels = [
  "google/nano-banana-2.1/edit",
  "openai/gpt-image-2/edit",
] as const;
export const imageModels = [...textModels, ...editModels] as const;
export type ImageModel = (typeof imageModels)[number];
export const modelLabels: Record<ImageModel, string> = {
  "fal-ai/flux/schnell": "FLUX Schnell",
  "fal-ai/flux/dev": "FLUX Dev",
  "google/nano-banana-2.1": "Nano Banana 2.1",
  "openai/gpt-image-2": "GPT Image 2",
  "google/nano-banana-2.1/edit": "Nano Banana 2.1 Edit",
  "openai/gpt-image-2/edit": "GPT Image 2 Edit",
};

export function supportsTask(model: string, editing: boolean) {
  const options: readonly string[] = editing ? editModels : textModels;
  return options.includes(model);
}

// Early feedback only. The server-side review enforces the boundary regardless of language.
export function promptIssue(prompt: string) {
  if (
    /\b(?:create|generate|produce|make|render|edit|animate|give me|turn .* into)\b[^.!?\n]{0,55}\b(?:videos?|movies?|animation|animated gif|audio|music|songs?|soundtracks?|3d models?)\b/i.test(
      prompt,
    ) ||
    /^\s*(?:animate|videos?|audio|music|text.to.video|image.to.video)\b/i.test(
      prompt,
    )
  )
    return "This version supports still images only.";
  if (
    /\b(?:batch|multiple|several|[2-9]|\d{2,}|two|three|four|five|six|seven|eight|nine|ten)\s+(?:different\s+)?(?:runs?|variations?|versions?|images?|pictures?|photos?|outputs?)\b/i.test(
      prompt.replace(/\b\d{2,5}\s*[x\u00d7]\s*\d{2,5}\b/gi, "size"),
    )
  )
    return "Plan one image at a time.";
  if (/(?:^|\s)@\S+|\b(?:fal-ai|google|openai)\/[\w.-]+/i.test(prompt))
    return "Choose a model from the selector and describe the image without model commands.";
}
