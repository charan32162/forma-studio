# Forma Studio — Product Engineering Write-up

**Pasupuleti Charanraj** · [GitHub](https://github.com/charan32162) · [Portfolio](https://pasupuleticharanraj.github.io/)

A small brand owner needs a product photo for a launch. They can describe the lighting and the mood, but may be unsure which model to choose or when a click will cost money.

## Version 1

- **Start with a brief.** Sign in to the private workspace, then write a prompt or adapt one of six examples. FLUX Schnell is the default. You can change the model and framing before sending.
- **Review before generating.** Check the proposed image, then approve the plan. If fal asks for a separate cost decision, the app explains what that approval covers.
- **Keep the result.** Expand or download the image in the chat. The cost panel shows the reported generation subtotal. Media links can expire.
- **Return without starting over.** Reopen a conversation in the same browser and check its status. Reconnecting uses the existing request to avoid a duplicate submission.

## Version 2 in priority order

1. **Reference editing.** Keep the product intact while changing its background.
2. **Synced history.** Use a personal account to continue a draft on another device.
3. **Model comparisons and spending caps.** Compare quality within a budget.
4. **Saved recipes.** Reuse a campaign’s lighting, framing and style.
5. **Asset management.** Find an approved image among earlier drafts.
6. **Shared workspaces.** Collect feedback on a draft before publishing.
7. **Video editing.** Turn a product still into a short campaign clip.
8. **Audio generation.** Add a soundtrack to a clip.
9. **3D generation.** Explore a product from new angles.

## Why I chose this scope

I wanted a small brand owner to get one usable photo quickly. I deferred reference editing because I could not verify the number of outputs before approval. The cost dialog explains a related limit. A single approval can release more than one generation, even when the user requests one image.

## What the first photo taught me

Testing a perfume brief exposed a bug. After I approved the plan, fal asked for a separate cost decision. The app looked for the original plan in the new response and blocked progress. I learned to track the plan, queued step and image operation separately, then reconnect to the same request.

**One live test.** I requested a 512 × 512 photo of a black perfume bottle in golden light. FLUX Schnell returned one image in one operation. The image stayed in the conversation after I refreshed the page. The reported generation subtotal was $0.003.

I ran this supervised test locally with the fal Agent SDK. Automated tests used simulated fal responses for the full reviewer flow. Hosted generation and the other models remain unverified.
