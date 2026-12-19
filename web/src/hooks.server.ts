import type { Handle } from "@sveltejs/kit/hooks";

export const handle: Handle = ({ event, resolve }) =>
  resolve(event, {
    preload: (asset) => asset.type !== "font" || !asset.filename.includes("-ext-"),
  });
