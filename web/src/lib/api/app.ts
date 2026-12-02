import { API_BASE } from "./base-url";
import { makeApi } from "@great-minds/client";

export const connection = makeApi({
  baseUrl: API_BASE,
  fetch: async (input, init) => {
    const response = await fetch(input, init);
    if (response.status === 401) window.dispatchEvent(new Event("auth:unauthorized"));
    return response;
  },
});

export const { api, run, fork, stream } = connection;
