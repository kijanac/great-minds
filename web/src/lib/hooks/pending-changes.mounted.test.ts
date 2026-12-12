import { Uuid } from "@great-minds/domain";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { auth } from "#lib/auth.svelte.ts";
import Fixture from "./pending-changes-fixture.svelte";

const uuid = (value: number) =>
  Uuid.make(`00000000-0000-4000-8000-${String(value).padStart(12, "0")}`);
const person = (id: number, name: string, access: string, admin?: true) => ({
  id: uuid(id),
  user_id: uuid(id + 100),
  name,
  email: `${name.toLowerCase()}@example.com`,
  access,
  admin,
  requested_at: "2026-01-01T00:00:00Z",
  decided_at: null,
});
const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });

let target: HTMLDivElement;
let dispose: () => Promise<void>;
let people: ReturnType<typeof person>[];
let saves: { id: string; method: string; body: unknown; settle: (response: Response) => void }[];

const group = () => target.querySelector("details");
const names = (label: string) =>
  [...target.querySelectorAll(`ul[aria-label="${label}"] > li > button span span:first-child`)].map(
    (name) => name.textContent?.trim(),
  );
const roster = () => names("Active people and requests");
const denied = () => names("People without access");
const setAccess = (id: number, access: string) => {
  people = people.map((entry) => (entry.id === uuid(id) ? { ...entry, access } : entry));
};

const row = (name: string) => {
  const found = [...target.querySelectorAll("li")].find((item) => item.textContent?.includes(name));
  if (found === undefined) throw new Error(`Missing row: ${name}`);
  return found;
};
const press = (name: string, label: string) => {
  const button = [...row(name).querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (button === undefined) throw new Error(`Missing ${label} for ${name}`);
  button.click();
  flushSync();
};
const toggle = (name: string) => {
  row(name).querySelector("button")?.click();
  flushSync();
};
const settle = async (id: number, response: Response) => {
  await vi.waitFor(() => expect(saves.some((save) => save.id === uuid(id))).toBe(true));
  const save = saves.splice(
    saves.findIndex((entry) => entry.id === uuid(id)),
    1,
  )[0]!;
  save.settle(response);
  return save;
};

beforeEach(() => {
  target = document.createElement("div");
  document.body.append(target);
  people = [
    person(1, "Dmitri", "pending"),
    person(2, "Elena", "pending"),
    person(3, "Jules", "granted"),
    { ...person(4, "Mara", "granted", true), user_id: uuid(900) },
    person(5, "Ada", "granted"),
    person(6, "Inez", "denied"),
  ];
  saves = [];
  auth.isAuthenticated = true;
  auth.userId = uuid(900);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      location.origin,
    );
    const method = init?.method ?? "GET";
    if (method === "GET") return json(people);
    return new Promise<Response>((resolve) =>
      saves.push({
        id: url.pathname.split("/").at(-1) ?? "",
        method,
        body: JSON.parse(String(init?.body)) as unknown,
        settle: resolve,
      }),
    );
  });
  const component = mount(Fixture, { target });
  dispose = () => unmount(component);
  flushSync();
});

afterEach(async () => {
  await dispose();
  target.remove();
  vi.unstubAllGlobals();
});

it("shows pending decisions without granting access early, and retains a failed save", async () => {
  await vi.waitFor(() => expect(row("Dmitri").textContent).toContain("requested"));
  expect(row("Dmitri").textContent).not.toContain("Approve");

  toggle("Dmitri");
  press("Dmitri", "Approve");
  expect(row("Dmitri").textContent).toContain("Approving…");
  expect(row("Dmitri").textContent).toContain("requested");
  expect(row("Dmitri").textContent).not.toContain("Add to vault");

  toggle("Elena");
  press("Elena", "Decline");
  expect(row("Elena").textContent).toContain("Declining…");
  expect(row("Dmitri").querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
  expect(row("Dmitri").querySelector("button")?.textContent).toContain("Approving…");

  await settle(1, new Response(null, { status: 503 }));
  setAccess(2, "denied");
  await settle(2, new Response(null, { status: 204 }));

  await vi.waitFor(() => {
    expect(roster()).not.toContain("Elena");
    expect(denied()).toEqual(["Elena", "Inez"]);
    expect(group()?.open).toBe(false);
    expect(document.activeElement).toBe(group()?.querySelector("summary"));
  });
  toggle("Dmitri");
  expect(row("Dmitri").textContent).toContain("Approve");
  expect(target.querySelector('[role="alert"]')?.textContent).toContain("503");
});

it("confirms admin changes in the expanded row and only updates the role after the server saves it", async () => {
  await vi.waitFor(() => expect(row("Jules").textContent).not.toContain("Make admin"));
  toggle("Mara");
  expect(row("Mara").textContent).toContain("admin");
  expect(row("Mara").textContent).not.toContain("Remove as admin");
  toggle("Jules");
  press("Jules", "Make admin…");
  await vi.waitFor(() => expect(document.activeElement?.textContent?.trim()).toBe("Cancel"));
  expect(saves).toHaveLength(0);
  press("Jules", "Cancel");
  await vi.waitFor(() => expect(document.activeElement?.textContent?.trim()).toBe("Make admin…"));

  press("Jules", "Make admin…");
  press("Jules", "Make admin");
  expect(row("Jules").textContent).toContain("Making admin…");
  expect(row("Jules").textContent).not.toContain("Remove as admin");
  toggle("Mara");
  expect(row("Jules").querySelector("button")?.textContent).toContain("Making admin…");
  expect(await settle(3, new Response(null, { status: 503 }))).toMatchObject({
    method: "PATCH",
    body: { admin: true },
  });
  await vi.waitFor(() =>
    expect(target.querySelector('[role="alert"]')?.textContent).toContain("503"),
  );
  await vi.waitFor(() => expect(row("Jules").textContent).not.toContain("Making admin…"));

  toggle("Jules");
  press("Jules", "Make admin…");
  press("Jules", "Make admin");
  people = people.map((entry) => (entry.id === uuid(3) ? { ...entry, admin: true } : entry));
  await settle(3, new Response(null, { status: 204 }));
  await vi.waitFor(() => {
    expect(row("Jules").querySelector("button")?.textContent?.trim().endsWith("admin")).toBe(true);
    expect(row("Jules").textContent).toContain("Remove as admin…");
    expect(row("Jules").textContent).not.toContain("Making admin…");
  });

  press("Jules", "Remove as admin…");
  expect(row("Jules").textContent).toContain("They keep server access and vault roles.");
  press("Jules", "Remove as admin");
  people = people.map((entry) => (entry.id === uuid(3) ? { ...entry, admin: undefined } : entry));
  expect(await settle(3, new Response(null, { status: 204 }))).toMatchObject({
    method: "PATCH",
    body: { admin: false },
  });
  await vi.waitFor(() => expect(row("Jules").textContent).toContain("Make admin…"));
  expect(roster()).toContain("Jules");
});

it("sorts the roster and lets an admin reapprove someone from the collapsed No access group", async () => {
  await vi.waitFor(() => expect(roster()).toEqual(["Dmitri", "Elena", "Mara", "Ada", "Jules"]));
  expect(denied()).toEqual(["Inez"]);
  expect(group()?.open).toBe(false);
  const summary = group()!.querySelector("summary")!;
  summary.click();
  expect(group()?.open).toBe(true);
  toggle("Inez");
  press("Inez", "Approve");
  expect(row("Inez").textContent).toContain("Approving…");
  expect(roster()).not.toContain("Inez");

  summary.focus();
  summary.click();
  expect(group()?.open).toBe(false);
  expect(summary.textContent).toContain("Approving…");
  setAccess(6, "granted");
  expect(await settle(6, new Response(null, { status: 204 }))).toMatchObject({
    method: "POST",
    body: { access: "granted" },
  });
  await vi.waitFor(() => {
    expect(group()).toBeNull();
    expect(roster()).toEqual(["Dmitri", "Elena", "Mara", "Ada", "Inez", "Jules"]);
    expect(document.activeElement).toBe(row("Inez").querySelector("button"));
  });
});
